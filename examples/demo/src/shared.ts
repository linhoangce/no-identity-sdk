// State and file helpers shared by the demo commands. All key material written here is
// synthetic and for local testing only.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { importSigningKey } from "@no-identity/protocol";

const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));
// pnpm runs package scripts inside examples/demo; INIT_CWD is where the user typed the command.
const invokedFrom = process.env.INIT_CWD ?? process.cwd();

export const DEFAULT_ORIGIN = "http://localhost:8787";
export const SERVICE_NAME = "Pacific Air";
export const stateDir = resolve(invokedFrom, process.env.NO_IDENTITY_DEMO_DIR ?? join(repoRoot, ".demo"));
export const statePath = (name: string) => join(stateDir, name);
export const userPath = (path: string) => resolve(invokedFrom, path);

/** The values the synthetic wallet discloses, keyed by mdoc element name. */
export const WALLET_VALUES: Record<string, string> = {
  given_name: "Jordan",
  family_name: "Whitfield",
  given_name_unicode: "Jordan",
  family_name_unicode: "Whitfield",
  birth_date: "1990-01-01",
  nationality: "CA",
  document_number: "SYN123456",
};

export function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

export function readState(name: string): Buffer {
  if (!existsSync(statePath(name))) fail(`Missing ${statePath(name)}. Run "pnpm demo:init" first.`);
  return readFileSync(statePath(name));
}

export function writeState(name: string, data: string): void {
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(statePath(name), data);
}

export const readJson = (name: string) => JSON.parse(readState(name).toString("utf8"));
export const loadSigningKey = async (name: string) => importSigningKey(readJson(name));

export function pem(label: string, der: ArrayBuffer | Uint8Array): string {
  const base64 = Buffer.from(der instanceof Uint8Array ? der : new Uint8Array(der)).toString("base64");
  return `-----BEGIN ${label}-----\n${base64.match(/.{1,64}/g)!.join("\n")}\n-----END ${label}-----\n`;
}

/** DER blocks from a PEM file, in file order. A file without PEM armour is read as one DER block. */
export function derBlocks(file: Buffer, label: string): Uint8Array[] {
  const text = file.toString("latin1");
  if (!text.includes("-----BEGIN ")) return [new Uint8Array(file)];
  const blocks = [...text.matchAll(new RegExp(`-----BEGIN ${label}-----([\\s\\S]*?)-----END ${label}-----`, "g"))];
  if (!blocks.length) throw new Error(`no ${label} block found`);
  return blocks.map(block => new Uint8Array(Buffer.from(block[1]!, "base64")));
}

/** Checks that a value is a bare origin the provider accepts: HTTPS, or http://localhost for local runs. */
export function parseOrigin(value: string): URL {
  let url: URL;
  try { url = new URL(value); } catch { return fail(`"${value}" is not a URL.`); }
  if (url.origin !== value) fail(`"${value}" must be an origin with no path, for example ${DEFAULT_ORIGIN}.`);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && url.hostname === "localhost")) fail("The origin must be HTTPS, or http://localhost for local runs.");
  return url;
}
