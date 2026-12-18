// State and file helpers shared by the demo commands. All key material written here is
// synthetic and for local testing only.

import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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

/**
 * The issuer certificate (IACA) that signs the Multipaz Test App's test documents. A public test
 * certificate from the Apache-2.0 Multipaz repository, entry "OWF Multipaz TestApp Issuer".
 */
export const MULTIPAZ_TESTAPP_IACA = {
  file: "multipaz-testapp-iaca.pem",
  source: "https://github.com/openwallet-foundation/multipaz/blob/main/multipaz-tools/server/src/main/resources/default_trusted_issuers.json",
  /** SHA-256 of the DER certificate. */
  sha256: "3a7c05a9a461057c6d9227b507d3edf4048561650d96b1063d33b09aced2d83d",
  pem: `-----BEGIN CERTIFICATE-----
MIICpjCCAi2gAwIBAgIQHyvMrE3RZ4oX+HFDYeHDtzAKBggqhkjOPQQDAzAuMR8wHQYDVQQDDBZP
V0YgTXVsdGlwYXogVEVTVCBJQUNBMQswCQYDVQQGEwJVUzAeFw0yNDEyMDEwMDAwMDBaFw0zNDEy
MDEwMDAwMDBaMC4xHzAdBgNVBAMMFk9XRiBNdWx0aXBheiBURVNUIElBQ0ExCzAJBgNVBAYTAlVT
MHYwEAYHKoZIzj0CAQYFK4EEACIDYgAE+QDye70m2O0llPXMjVjxVZz3m5k6agT+wih+L79b7jyq
Ul99sbeUnpxaLD+cmB3HK3twkA7fmVJSobBc+9CDhkh3mx6n+YoH5RulaSWThWBfMyRjsfVODkos
HLCDnbPVo4IBDjCCAQowDgYDVR0PAQH/BAQDAgEGMBIGA1UdEwEB/wQIMAYBAf8CAQAwTAYDVR0S
BEUwQ4ZBaHR0cHM6Ly9naXRodWIuY29tL29wZW53YWxsZXQtZm91bmRhdGlvbi1sYWJzL2lkZW50
aXR5LWNyZWRlbnRpYWwwVgYDVR0fBE8wTTBLoEmgR4ZFaHR0cHM6Ly9naXRodWIuY29tL29wZW53
YWxsZXQtZm91bmRhdGlvbi1sYWJzL2lkZW50aXR5LWNyZWRlbnRpYWwvY3JsMB0GA1UdDgQWBBSr
ZRvgVsKQU/Hdf2zkh75o3mDJ9TAfBgNVHSMEGDAWgBSrZRvgVsKQU/Hdf2zkh75o3mDJ9TAKBggq
hkjOPQQDAwNnADBkAjAciPNHDDsB4qeUja6RPzgFdOS3zbWTBXyPbjfRJDo3nrnXxirEEYh1YSID
bs0/1scCMG/nV5cMCZbC3QASVS1H6170NR2KYQ/1C8uvuS/c1b0YyilAY9XXvQhISdWcKFRM/Q==
-----END CERTIFICATE-----
`,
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
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  // Private keys are readable by their owner only; chmod also covers a file --force replaces.
  const mode = /key\.(json|pem)$/.test(name) ? 0o600 : 0o644;
  writeFileSync(statePath(name), data, { mode });
  chmodSync(statePath(name), mode);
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
