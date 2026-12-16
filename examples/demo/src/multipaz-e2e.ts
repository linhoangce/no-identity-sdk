// Runs the demo provider and agent against a wallet built on the Multipaz library, as separate
// processes over real HTTP, for both presentation profiles. It checks the request and response
// bytes against an independent implementation; no browser, phone or wallet screen is involved.
// Not part of the repository's required checks: it needs a JDK and downloads the Multipaz libraries.

import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { MULTIPAZ_HARNESS_IACA } from "./multipaz-wallet.ts";

const MDL = "org.iso.18013.5.1.mDL", PHOTO_ID = "org.iso.23220.photoid.1";
const NAME_AND_BIRTH = ["person.given_name", "person.family_name", "person.birth_date"];
/** rejected: the reason the provider must log. refused: the wallet must decline to answer, and log this. */
interface Case { name: string; profile: "annex-c" | "openid4vp"; docTypes: string[]; fields?: string[]; anchor?: string; walletOrigin?: string; rejected?: string; refused?: string }
const cases: Case[] = [
  { name: "Annex C, driving licence", profile: "annex-c", docTypes: [MDL] },
  { name: "OpenID4VP, driving licence", profile: "openid4vp", docTypes: [MDL] },
  { name: "Annex C, driving licence, more fields", profile: "annex-c", docTypes: [MDL], fields: [...NAME_AND_BIRTH, "person.nationality", "document.driving_licence_number"] },
  { name: "OpenID4VP, driving licence, more fields", profile: "openid4vp", docTypes: [MDL], fields: [...NAME_AND_BIRTH, "person.nationality", "document.driving_licence_number"] },
  { name: "Annex C, either document", profile: "annex-c", docTypes: [MDL, PHOTO_ID] },
  { name: "OpenID4VP, either document", profile: "openid4vp", docTypes: [MDL, PHOTO_ID] },
  { name: "OpenID4VP, either document, photo ID first", profile: "openid4vp", docTypes: [PHOTO_ID, MDL] },
  // Known difference: the registry asks a photo ID for given_name_unicode and family_name_unicode, as Apple
  // documents them. Multipaz's photo ID follows a later ISO/IEC 23220 draft and has given_name and family_name.
  { name: "Annex C, photo ID (known difference in element names)", profile: "annex-c", docTypes: [PHOTO_ID], rejected: "missing_element:person.given_name" },
  { name: "OpenID4VP, photo ID (known difference in element names)", profile: "openid4vp", docTypes: [PHOTO_ID], refused: "No matches for credential query" },
  { name: "Annex C, wallet told another origin", profile: "annex-c", docTypes: [MDL], walletOrigin: "https://other.example", refused: "SignatureVerificationException" },
  { name: "OpenID4VP, wallet told another origin", profile: "openid4vp", docTypes: [MDL], walletOrigin: "https://other.example", rejected: "verifier:device_signature_invalid" },
  { name: "Annex C, issuer the provider does not trust", profile: "annex-c", docTypes: [MDL], anchor: "issuer-ca.pem", rejected: "verifier:untrusted_issuer" },
  { name: "OpenID4VP, issuer the provider does not trust", profile: "openid4vp", docTypes: [MDL], anchor: "issuer-ca.pem", rejected: "verifier:untrusted_issuer" },
];

const demoDir = fileURLToPath(new URL("..", import.meta.url));
const state = mkdtempSync(join(tmpdir(), "no-identity-multipaz-"));
const children: ChildProcess[] = [];

function start(script: string, args: string[] = []) {
  const child = spawn(process.execPath, ["--import", "tsx", join(demoDir, "src", `${script}.ts`), ...args], {
    cwd: demoDir, env: { ...process.env, NO_IDENTITY_DEMO_DIR: state }, stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(child);
  const process_ = { child, output: "", exit: new Promise<number | null>(resolve => child.on("close", resolve)) };
  for (const stream of [child.stdout!, child.stderr!]) stream.on("data", chunk => { process_.output += chunk; });
  return process_;
}
type Started = ReturnType<typeof start>;

async function finished(name: string, started: Started): Promise<string> {
  const code = await started.exit;
  assert.equal(code, 0, `${name} exited with ${code}:\n${started.output}`);
  return started.output;
}

async function seen(name: string, started: Started, pattern: RegExp, seconds = 60): Promise<RegExpMatchArray> {
  for (const deadline = Date.now() + seconds * 1000; Date.now() < deadline; await new Promise(resolve => setTimeout(resolve, 100))) {
    const match = started.output.match(pattern);
    if (match) return match;
    if (started.child.exitCode !== null) break;
  }
  throw new Error(`${name} did not print ${pattern} within ${seconds} seconds:\n${started.output}`);
}

const freePort = () => new Promise<number>((resolve, reject) => {
  const server = createServer().once("error", reject).listen(0, "localhost", () => {
    const { port } = server.address() as { port: number };
    server.close(() => resolve(port));
  });
});

async function run(test: Case): Promise<void> {
  const origin = `http://localhost:${await freePort()}`;
  const anchor = join(state, test.anchor ?? MULTIPAZ_HARNESS_IACA);
  const fields = test.fields ?? NAME_AND_BIRTH;
  const provider = start("provider", [
    "--origin", origin, "--profile", test.profile, "--reader-key", join(state, "reader-key.pem"), "--reader-chain", join(state, "reader-chain.pem"),
    ...(test.profile === "openid4vp" ? ["--trust-mode", "google-direct-rp"] : []),
    ...test.docTypes.flatMap(docType => ["--doc-type", docType, "--trust-anchor", `${docType}=${anchor}`]),
    ...fields.flatMap(field => ["--field", field]), "--show-values",
  ]);
  try {
    await seen("provider", provider, /Provider listening on /);
    const agent = start("agent", ["--origin", origin, "--yes", "--verbose", "--interval", "0.5", "--timeout", "60"]);
    const [, shareUrl] = await seen("agent", agent, /^Share URL: (\S+)$/m);
    const wallet = start("multipaz", [shareUrl!, ...(test.walletOrigin ? ["--origin", test.walletOrigin] : [])]);
    if (test.rejected || test.refused) {
      assert.equal(await wallet.exit, 1, `the wallet step did not fail:\n${wallet.output}`);
      if (test.refused) assert.ok(wallet.output.includes("did not answer the request") && wallet.output.includes(test.refused) && !provider.output.includes("request_rejected"), `the wallet did not refuse the request:\n${wallet.output}\n${provider.output}`);
      else assert.ok(provider.output.includes(`request_rejected invalid_response (${test.rejected})`), `the provider did not log ${test.rejected}:\n${provider.output}\n${wallet.output}`);
      assert.ok(!/^Reservation recorded /m.test(provider.output), provider.output);
      agent.child.kill();
      return;
    }
    await finished("wallet", wallet).catch(error => { throw new Error(`${error.message}\n${provider.output}`); });
    const agentOutput = await finished("agent", agent);
    assert.match(agentOutput, /^Booking completed\. Locator: [A-Z0-9]{4,12}$/m);
    const [reservation] = await seen("provider", provider, /^Reservation recorded .*$/m, 10);
    // --show-values prints what the wallet disclosed. None of it may reach the agent.
    const disclosed = [...reservation!.matchAll(/([a-z_.]+)=("(?:[^"\\]|\\.)*")/g)].map(match => [match[1]!, JSON.parse(match[2]!) as string] as const);
    assert.deepEqual(disclosed.map(([field]) => field), fields, reservation);
    // A short value such as a country code also turns up by chance inside the tokens the agent prints, so it is looked for as a JSON string.
    for (const [field, value] of disclosed) assert.ok(!agentOutput.includes(value.length < 6 ? JSON.stringify(value) : value), `the agent's output contains the value of ${field}`);
  } finally {
    provider.child.kill();
  }
}

try {
  await finished("init", start("init"));
  await finished("multipaz init", start("multipaz", ["init"]));
  let failed = 0;
  for (const test of cases) {
    try {
      await run(test);
      console.log(`ok       ${test.name}`);
    } catch (error) {
      failed++;
      console.log(`FAILED   ${test.name}\n${(error as Error).message.replace(/^/gm, "         ")}`);
    }
  }
  if (failed) process.exitCode = 1;
  else console.log(`Multipaz run: ${cases.length} cases behaved as expected against the Multipaz library. No browser or phone was involved.`);
} finally {
  for (const child of children) child.kill();
  rmSync(state, { recursive: true, force: true });
}
