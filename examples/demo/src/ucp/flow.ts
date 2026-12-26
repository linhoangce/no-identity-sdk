// The roles of the UCP experiment, wired in memory: a provider app, a UCP-only platform client
// on an observed transport, and a traveler with a synthetic wallet on a separate transport.
// "pnpm demo:ucp" and "pnpm demo:ucp:e2e" both start here, so the tests exercise the same flow
// the demo prints.
//
// Requests use absolute synthetic HTTPS URLs and Hono's app.request(): an in-process REST
// simulation, not live TLS, and the client is not a tested third-party UCP client.

import { DEFAULT_FIELD_REGISTRY, FieldRegistry, MDL, createAnnexCAdapter, webCryptoReaderAuthSigner, type Clock } from "@no-identity/booking-provider";
import { describeWalletRequest, fixtureWallet, readerCertificate, testCa, type WalletRequest } from "../synthetic-wallet.ts";
import { SERVICE_NAME, WALLET_VALUES } from "../shared.ts";
import type { Exchange } from "./checks.ts";
import { UcpCheckoutClient, type Transport } from "./client.ts";
import { createUcpProvider, type Fare, type Platform, type ProviderEvent } from "./provider.ts";

export const ORIGIN = "https://airline.example";
export const BASE_PATH = "/ucp/v1";
export const ENDPOINT = `${ORIGIN}${BASE_PATH}`;
export const PLATFORM: Platform = { id: "assistant", profile: "https://assistant.example/.well-known/ucp", apiKey: "synthetic-platform-key-assistant" };
export const OTHER_PLATFORM: Platform = { id: "other", profile: "https://other-assistant.example/.well-known/ucp", apiKey: "synthetic-platform-key-other" };
export const FIELDS = ["person.given_name", "person.family_name", "person.birth_date", "document.driving_licence_number"];
/** What the provider must hold after a successful wallet step, by registry field. Synthetic. */
export const EXPECTED: Record<string, string> = {
  "person.given_name": WALLET_VALUES.given_name!,
  "person.family_name": WALLET_VALUES.family_name!,
  "person.birth_date": WALLET_VALUES.birth_date!,
  "document.driving_licence_number": WALLET_VALUES.document_number!,
};
/** Every value the synthetic wallet holds that is long enough to search for. */
export const CANARIES = [...new Set(Object.values(WALLET_VALUES))].filter(value => value.length >= 4);
const START = Date.parse("2026-12-18T09:00:00Z");

export class TestClock implements Clock {
  constructor(private ms: number) {}
  nowMs() { return this.ms; }
  nowSeconds() { return Math.floor(this.ms / 1000); }
  now() { return new Date(this.ms); }
  advanceSeconds(seconds: number) { this.ms += seconds * 1000; }
}

/** Records every exchange on one transport, raw, before the caller parses anything. */
export class Observer {
  readonly exchanges: Exchange[] = [];
  constructor(private readonly clock: Clock) {}
  wrap(inner: Transport): Transport {
    return async (url, init) => {
      const requestHeaders = [...new Headers(init.headers).entries()];
      const requestBody = typeof init.body === "string" ? init.body : "";
      const response = await inner(url, init);
      const responseBody = await response.text();
      this.exchanges.push({ method: init.method ?? "GET", url, requestHeaders, requestBody, status: response.status, responseHeaders: [...response.headers.entries()], responseBody, at: this.clock.nowSeconds() });
      return new Response(responseBody, { status: response.status, headers: response.headers });
    };
  }
}

export const fare = (clock: Clock, overrides: Partial<Fare> = {}): Fare => ({
  itemId: "pa1427-lax-sfo", version: 1, flight: "PA 1427",
  title: "PA 1427 Los Angeles to San Francisco", summary: "Nonstop · Economy · 1 carry-on bag",
  date: new Date(clock.nowMs() + 30 * 24 * 3600 * 1000).toISOString().slice(0, 10),
  departs: "07:30 LAX", arrives: "08:57 SFO", price: 12900, currency: "USD",
  ...overrides,
});

type Wallet = Awaited<ReturnType<typeof fixtureWallet>>;
export type WalletOptions = Parameters<Wallet>[2];

/** The traveler's browser and wallet. It talks to the provider only, never to the platform. */
function traveler(transport: Transport, wallets: { trusted: Wallet; untrusted: Wallet }) {
  return {
    /** Opens the provider page. The wallet shows what the request asks for; nothing is shared yet. */
    async open(url: string) {
      const page = await transport(url, { method: "GET" });
      const markup = await page.text();
      if (page.status !== 200) return { ok: false, status: page.status } as const;
      const embedded = markup.match(/<script id="wallet-request"[^>]*>([\s\S]*?)<\/script>/);
      const request = (JSON.parse(embedded?.[1] ?? "[]") as WalletRequest[]).find(entry => entry.protocol === "org-iso-mdoc");
      if (!request) throw new Error("The provider page has no Annex C request.");
      const listed = (markup.match(/<ul id="fields">([\s\S]*?)<\/ul>/)?.[1].match(/<li>/g) ?? []).length;
      return { ok: true, status: page.status, request, review: describeWalletRequest(request), fieldsListed: listed } as const;
    },
    /** The wallet's answer after the traveler consents. Synthetic credential only. */
    answer(request: WalletRequest, options: Partial<WalletOptions> & { issuer?: "trusted" | "untrusted" } = {}) {
      const { issuer = "trusted", ...rest } = options;
      return wallets[issuer]({ protocol: "org-iso-mdoc", data: request.data }, ORIGIN, { values: WALLET_VALUES, validUntil: new Date(START + 365 * 24 * 3600 * 1000), ...rest });
    },
    /** What the page posts back to the provider. Returns the HTTP status and the raw body. */
    async submit(url: string, response: unknown, options: { origin?: string } = {}) {
      const result = await transport(`${url}/response`, { method: "POST", headers: { "Content-Type": "application/json", Origin: options.origin ?? ORIGIN }, body: JSON.stringify(response) });
      return { status: result.status, body: await result.text() };
    },
  };
}

export async function createScenario() {
  const clock = new TestClock(START);
  const registry = FieldRegistry.load(DEFAULT_FIELD_REGISTRY);
  // Ephemeral synthetic PKI: a reader authority the wallet trusts, and issuers.
  const readerCa = await testCa(), issuerCa = await testCa(), strangerCa = await testCa();
  const reader = await readerCertificate(readerCa, SERVICE_NAME);
  const presentation = createAnnexCAdapter({ readerAuthSigner: webCryptoReaderAuthSigner(reader.keys.privateKey, [new Uint8Array(reader.cert.rawData)]) });
  const catalog = new Map<string, Fare>();
  const current = fare(clock);
  catalog.set(current.itemId, current);
  const events: ProviderEvent[] = [];
  const provider = createUcpProvider({
    origin: ORIGIN, serviceName: SERVICE_NAME, basePath: BASE_PATH,
    platforms: [PLATFORM, OTHER_PLATFORM], catalog,
    identity: { fields: FIELDS, docTypes: [MDL] }, registry, presentation,
    trustAnchors: { [MDL]: [new Uint8Array(issuerCa.certificate.rawData)] },
    paymentHandlers: { "example.airline.sandbox_card": [{ id: "sandbox_card", version: "2026-08-25", available_instruments: [{ type: "card" }] }] },
    clock, checkoutTtlSeconds: 30 * 60, handoffTtlSeconds: 10 * 60,
    log: event => events.push(event),
  });
  const appTransport: Transport = async (url, init) => provider.app.request(url, init);
  const agent = new Observer(clock), other = new Observer(clock);
  const wallets = { trusted: await fixtureWallet(readerCa, issuerCa), untrusted: await fixtureWallet(readerCa, strangerCa) };
  return {
    clock, catalog, provider, events,
    agent,
    client: new UcpCheckoutClient({ endpoint: ENDPOINT, profile: PLATFORM.profile, apiKey: PLATFORM.apiKey, fetch: agent.wrap(appTransport) }),
    otherClient: new UcpCheckoutClient({ endpoint: ENDPOINT, profile: OTHER_PLATFORM.profile, apiKey: OTHER_PLATFORM.apiKey, fetch: other.wrap(appTransport) }),
    traveler: traveler(appTransport, wallets),
  };
}
export type Scenario = Awaited<ReturnType<typeof createScenario>>;
