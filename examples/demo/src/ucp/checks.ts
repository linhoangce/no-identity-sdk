// Independent checks for the UCP experiment. They read only what crossed the wire, the pinned
// UCP schema snapshot and the known synthetic values; none of them asks the provider whether it
// behaved. Results are counts and codes, never the payload that failed.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { Ajv2020, type ValidateFunction } from "ajv/dist/2020.js";
import formats from "ajv-formats";

export const UCP_VERSION = "2026-08-25";
const SNAPSHOT = new URL(`./schemas/${UCP_VERSION}/`, import.meta.url);
const OPENAPI = "services/shopping/rest.openapi.json";
const CHECKOUT = `https://ucp.dev/${UCP_VERSION}/schemas/shopping/checkout.json`;

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type JsonObject = { [key: string]: Json };
const isObject = (value: unknown): value is JsonObject => !!value && typeof value === "object" && !Array.isArray(value);

/** One HTTP exchange as the transport observer saw it, before any client parsing. */
export interface Exchange {
  method: string;
  url: string;
  requestHeaders: [string, string][];
  requestBody: string;
  status: number;
  responseHeaders: [string, string][];
  responseBody: string;
  /** Provider clock, in seconds, when the response arrived. */
  at?: number;
}

/** Reads the snapshot and fails unless every file matches the SHA-256 in its manifest. */
export function loadSnapshot(): Map<string, JsonObject> {
  const manifest = JSON.parse(readFileSync(new URL("manifest.json", SNAPSHOT), "utf8")) as { ucp_version: string; files: { path: string; sha256: string }[] };
  if (manifest.ucp_version !== UCP_VERSION || !manifest.files.length) throw new Error("The UCP schema manifest does not describe the pinned version.");
  const documents = new Map<string, JsonObject>();
  for (const { path, sha256 } of manifest.files) {
    const bytes = readFileSync(new URL(path, SNAPSHOT));
    if (createHash("sha256").update(bytes).digest("hex") !== sha256) throw new Error(`The UCP schema snapshot file ${path} does not match its manifest.`);
    documents.set(path, JSON.parse(bytes.toString("utf8")) as JsonObject);
  }
  return documents;
}

function walk(node: Json, visit: (node: JsonObject) => void): void {
  if (Array.isArray(node)) node.forEach(entry => walk(entry, visit));
  else if (isObject(node)) { visit(node); Object.values(node).forEach(entry => walk(entry, visit)); }
}

/**
 * The request view of a UCP schema for one operation, by the visibility rules UCP documents for
 * `ucp_request` (ucp-schema "Visibility Rules"): omit removes a property and its requirement,
 * required adds the requirement, optional removes it, no annotation leaves both unchanged.
 * A reimplementation for this experiment, not the official ucp-schema resolver.
 */
export function requestView(schema: JsonObject, operation: string): JsonObject {
  const copy = structuredClone(schema);
  walk(copy, node => {
    if (!isObject(node.properties)) return;
    const properties = node.properties;
    let required = Array.isArray(node.required) ? node.required.filter((entry): entry is string => typeof entry === "string") : [];
    for (const [name, property] of Object.entries(properties)) {
      if (!isObject(property) || !("ucp_request" in property)) continue;
      const annotation = property.ucp_request;
      const visibility = typeof annotation === "string" ? annotation : isObject(annotation) ? annotation[operation] : undefined;
      if (visibility !== undefined && !["omit", "required", "optional"].includes(visibility as string)) throw new Error(`unknown visibility for ${name}`);
      if (visibility === "omit") { delete properties[name]; required = required.filter(entry => entry !== name); }
      if (visibility === "required" && !required.includes(name)) required.push(name);
      if (visibility === "optional") required = required.filter(entry => entry !== name);
    }
    if (required.length) node.required = required; else delete node.required;
  });
  walk(copy, node => { delete node.ucp_request; delete node.ucp_response; });
  return copy;
}

function validator(documents: Iterable<JsonObject>): Ajv2020 {
  // Strict about unknown keywords and formats. strictTypes and strictRequired are authoring lints
  // that reject valid allOf compositions UCP uses ("required" next to properties defined elsewhere).
  const ajv = new Ajv2020({ strict: true, strictTypes: false, strictRequired: false, allErrors: true });
  formats.default(ajv);
  // Annotations UCP schemas carry besides JSON Schema keywords. They do not validate anything.
  for (const keyword of ["ucp_request", "ucp_response", "name", "version"]) ajv.addKeyword({ keyword });
  for (const document of documents) ajv.addSchema(document);
  return ajv;
}

export interface SchemaResult { valid: boolean; errors: number; keywords: string[] }
const result = (validate: ValidateFunction, value: unknown): SchemaResult => {
  const valid = validate(value) as boolean;
  // Keyword and schema location only: an instance path or message can quote the payload.
  return { valid, errors: validate.errors?.length ?? 0, keywords: [...new Set((validate.errors ?? []).map(error => `${error.keyword}@${error.schemaPath}`))] };
};

/** Validators built from the pinned snapshot: no network, real $ref and allOf graph. */
export function createUcpValidators(basePath: string) {
  const documents = loadSnapshot();
  const schemas = [...documents].filter(([path]) => path !== OPENAPI).map(([, document]) => document);
  const openapi = documents.get(OPENAPI)!;
  const components = openapi.components as JsonObject;
  const responseAjv = validator(schemas);
  // checkout_response from the OpenAPI description: oneOf the checkout and the error response.
  const response = responseAjv.compile({ $id: "urn:no-identity-demo:ucp-checkout-response", ...(components.schemas as JsonObject).checkout_response as JsonObject });
  const checkout = responseAjv.getSchema(CHECKOUT)!;
  const createAjv = validator(schemas.map(schema => requestView(schema, "create")));
  const create = createAjv.getSchema(CHECKOUT)!;

  const parameters = components.parameters as JsonObject;
  const headerAjv = new Ajv2020({ strict: true });
  formats.default(headerAjv);
  const paths = openapi.paths as JsonObject;
  /** Required request headers of an OpenAPI operation, checked against their declared schemas. */
  function headerProblems(method: string, url: string, headers: [string, string][]): string[] {
    const pathname = new URL(url).pathname;
    if (!pathname.startsWith(`${basePath}/`)) return ["outside_endpoint"];
    const path = pathname.slice(basePath.length);
    const template = Object.keys(paths).find(entry => new RegExp(`^${entry.replace(/\{[^}]+\}/g, "[^/]+")}$`).test(path));
    const operation = template && (paths[template] as JsonObject)[method.toLowerCase()];
    if (!isObject(operation)) return ["operation_not_in_openapi"];
    const problems: string[] = [];
    for (const reference of operation.parameters as JsonObject[]) {
      const parameter = parameters[String(reference.$ref).split("/").pop()!] as JsonObject;
      if (parameter.in !== "header" || parameter.required !== true) continue;
      const value = headers.find(([name]) => name.toLowerCase() === String(parameter.name).toLowerCase())?.[1];
      if (value === undefined) problems.push(`missing_header:${parameter.name}`);
      else if (!headerAjv.validate(parameter.schema as JsonObject, value)) problems.push(`invalid_header:${parameter.name}`);
    }
    return problems;
  }

  return {
    /** Any Create or Get Checkout response body, against checkout_response. */
    response: (value: unknown) => result(response, value),
    /** A success body against checkout.json alone. */
    checkout: (value: unknown) => result(checkout, value),
    /** A Create Checkout request body against the create view of checkout.json. */
    createRequest: (value: unknown) => result(create, value),
    headerProblems,
  };
}

const CHECKOUT_KEYS = ["ucp", "id", "line_items", "status", "currency", "totals", "links", "messages", "continue_url", "expires_at"];
const UCP_KEYS = ["version", "status", "capabilities", "payment_handlers"];
const LINE_ITEM_KEYS = ["id", "item", "quantity", "totals"];
const ITEM_KEYS = ["id", "title", "price"];
const MESSAGE_KEYS = ["type", "code", "severity", "content", "content_type", "path"];
const STATUSES = ["incomplete", "requires_escalation", "canceled"];

/**
 * Rules the schema cannot express, as codes. Totals add up, the lifecycle matches the messages,
 * the handoff is an HTTPS URL on the business origin, the session has not expired, and the body
 * has only the fields this slice is meant to return.
 */
export function checkoutProblems(body: unknown, context: { origin: string; nowSeconds: number }): string[] {
  const problems: string[] = [];
  const add = (code: string) => { if (!problems.includes(code)) problems.push(code); };
  if (!isObject(body)) return ["not_an_object"];
  for (const key of Object.keys(body)) if (!CHECKOUT_KEYS.includes(key)) add(`unexpected_field:${key}`);
  const ucp = body.ucp;
  if (!isObject(ucp) || ucp.version !== UCP_VERSION || ucp.status !== "success") add("envelope");
  else {
    for (const key of Object.keys(ucp)) if (!UCP_KEYS.includes(key)) add(`unexpected_field:ucp.${key}`);
    const capability = isObject(ucp.capabilities) ? ucp.capabilities["dev.ucp.shopping.checkout"] : undefined;
    if (!Array.isArray(capability) || !capability.some(entry => isObject(entry) && entry.version === UCP_VERSION)) add("capability");
  }
  const status = body.status;
  if (typeof status !== "string" || !STATUSES.includes(status)) add("status_out_of_scope");
  const lineItems = Array.isArray(body.line_items) ? body.line_items : [];
  let subtotal = 0;
  for (const line of lineItems) {
    if (!isObject(line) || !isObject(line.item)) { add("line_item"); continue; }
    for (const key of Object.keys(line)) if (!LINE_ITEM_KEYS.includes(key)) add(`unexpected_field:line_items.${key}`);
    for (const key of Object.keys(line.item)) if (!ITEM_KEYS.includes(key)) add(`unexpected_field:line_items.item.${key}`);
    const lineTotals = Array.isArray(line.totals) ? line.totals.filter(isObject) : [];
    const amount = (type: string) => lineTotals.find(total => total.type === type)?.amount;
    const expected = Number(line.item.price) * Number(line.quantity);
    if (amount("subtotal") !== expected || amount("total") !== expected) add("line_totals");
    subtotal += expected;
  }
  const totals = Array.isArray(body.totals) ? body.totals.filter(isObject) : [];
  const total = (type: string) => totals.filter(entry => entry.type === type).reduce((sum, entry) => sum + Number(entry.amount), 0);
  const adjustments = total("tax") + total("fee") + total("fulfillment") + total("discount") + total("items_discount");
  if (total("subtotal") !== subtotal || total("total") !== subtotal + adjustments) add("totals");
  const messages = Array.isArray(body.messages) ? body.messages.filter(isObject) : [];
  for (const message of messages) for (const key of Object.keys(message)) if (!MESSAGE_KEYS.includes(key)) add(`unexpected_field:messages.${key}`);
  const severities = messages.filter(message => message.type === "error").map(message => message.severity);
  const continueUrl = body.continue_url;
  const sameOrigin = (value: unknown) => typeof value === "string" && URL.canParse(value) && new URL(value).protocol === "https:" && new URL(value).origin === context.origin;
  if (status === "requires_escalation") {
    if (!sameOrigin(continueUrl) || new URL(String(continueUrl)).search || new URL(String(continueUrl)).hash) add("continue_url");
    if (!severities.some(severity => severity === "requires_buyer_input" || severity === "requires_buyer_review")) add("escalation_message");
    if (severities.includes("recoverable")) add("recoverable_before_escalation");
  }
  if (status === "incomplete" && severities.some(severity => String(severity).startsWith("requires_"))) add("escalation_without_status");
  if (status === "canceled" && continueUrl !== undefined) add("continue_url_on_terminal");
  const expires = typeof body.expires_at === "string" ? Date.parse(body.expires_at) / 1000 : NaN;
  if (!Number.isFinite(expires)) add("expires_at");
  else if (status !== "canceled" && expires <= context.nowSeconds) add("expired_but_open");
  const links = Array.isArray(body.links) ? body.links.filter(isObject) : [];
  if (!links.length || links.some(link => !sameOrigin(link.url))) add("links");
  walk(body as Json, node => { for (const value of Object.values(node)) if (typeof value === "string" && value.length > 500) add("long_string"); });
  return problems;
}

/** Spellings of a value a careless response might carry: as is, URL-encoded, base64, without separators. */
export function variants(values: string[]): string[] {
  const out = new Set<string>();
  for (const value of values) {
    out.add(value);
    out.add(encodeURIComponent(value));
    out.add(Buffer.from(value).toString("base64").replace(/=+$/, ""));
    out.add(Buffer.from(value).toString("base64url"));
    if (/[^A-Za-z0-9]/.test(value)) out.add(value.replace(/[^A-Za-z0-9]/g, ""));
  }
  return [...out].filter(value => value.length >= 4);
}

/** Wallet, presentation and native No Identity protocol markers that have no place on the agent path. */
export const PROTOCOL_MARKERS: RegExp[] = [
  /org-iso-mdoc/i, /openid4vp/i, /devicerequest/i, /encryptioninfo/i, /dcapi/i, /ciphertext/i, /vp_token/i, /wallet-request/i,
  /booking_intent/i, /agent-proof/i, /continuation/i, /no-identity/i, /txn_id/i, /offer_sha256/i, /identity_accepted/i,
  /\b(person|document)\.[a-z_]+\b/, /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+\./, /-----BEGIN/,
];

/** How many of the texts contain any needle, case-insensitively. */
export function countHits(texts: string[], needles: string[]): number {
  const lower = needles.map(needle => needle.toLowerCase());
  return texts.filter(text => lower.some(needle => text.toLowerCase().includes(needle))).length;
}
export const countMarkers = (texts: string[]) => texts.filter(text => PROTOCOL_MARKERS.some(marker => marker.test(text))).length;

/** Every text an exchange carries, for scanning. */
export function exchangeTexts(exchange: Exchange): string[] {
  return [exchange.url, ...exchange.requestHeaders.map(([name, value]) => `${name}: ${value}`), exchange.requestBody, String(exchange.status), ...exchange.responseHeaders.map(([name, value]) => `${name}: ${value}`), exchange.responseBody];
}

export interface AgentPathReport {
  requests: number;
  nonCheckoutRequests: number;
  headerProblems: number;
  identityValueHits: number;
  protocolMarkerHits: number;
  handoffOutsideResponses: number;
}

/**
 * The agent's side of the boundary: every request and raw response the platform exchanged, the
 * platform's own messages and the printed output. Continue URLs may appear in response bodies
 * only; nowhere else on the agent path and never in output.
 */
export function agentPathReport(exchanges: Exchange[], options: { endpoint: string; canaries: string[]; clientMessages: string[]; printed: string[]; headerProblems: (method: string, url: string, headers: [string, string][]) => string[] }): AgentPathReport {
  const checkoutCall = new RegExp(`^${options.endpoint.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/checkout-sessions(/[A-Za-z0-9_-]+)?$`);
  const handoffs = new Set<string>();
  for (const exchange of exchanges) {
    try {
      const body = JSON.parse(exchange.responseBody) as { continue_url?: unknown };
      if (typeof body.continue_url === "string") { handoffs.add(body.continue_url); handoffs.add(new URL(body.continue_url).pathname.split("/").pop()!); }
    } catch { /* Not JSON: scanned as text below. */ }
  }
  const texts = [...exchanges.flatMap(exchangeTexts), ...options.clientMessages, ...options.printed];
  const outside = [...exchanges.flatMap(exchange => exchangeTexts({ ...exchange, responseBody: "" })), ...options.clientMessages, ...options.printed];
  return {
    requests: exchanges.length,
    nonCheckoutRequests: exchanges.filter(exchange => !(exchange.method === "POST" || exchange.method === "GET") || !checkoutCall.test(exchange.url)).length,
    headerProblems: exchanges.reduce((sum, exchange) => sum + options.headerProblems(exchange.method, exchange.url, exchange.requestHeaders).length, 0),
    identityValueHits: countHits(texts, variants(options.canaries)),
    protocolMarkerHits: countMarkers(texts),
    handoffOutsideResponses: countHits(outside, [...handoffs]),
  };
}
