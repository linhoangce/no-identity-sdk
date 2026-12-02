// Runs the demo end to end as separate processes over real HTTP: init, provider, agent and
// synthetic wallet. Fails unless one booking completes with one reservation and the agent's
// output, including every response body it received, contains no identity value.

import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { WALLET_VALUES } from "./shared.ts";

const demoDir = fileURLToPath(new URL("..", import.meta.url));
const state = mkdtempSync(join(tmpdir(), "no-identity-demo-"));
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

try {
  await finished("init", start("init"));
  const origin = `http://localhost:${await freePort()}`;
  const provider = start("provider", ["--origin", origin]);
  await seen("provider", provider, /Provider listening on /);

  const agent = start("agent", ["--origin", origin, "--yes", "--verbose", "--interval", "0.5", "--timeout", "60"]);
  const [, shareUrl] = await seen("agent", agent, /^Share URL: (\S+)$/m);
  await finished("wallet", start("wallet", [shareUrl!]));
  const agentOutput = await finished("agent", agent);

  assert.match(agentOutput, /^Booking completed\. Locator: [A-Z0-9]{4,12}$/m);
  await seen("provider", provider, /^Reservation recorded /m, 10);
  assert.equal(provider.output.match(/^Reservation recorded /gm)?.length, 1, provider.output);
  assert.ok(provider.output.includes(`person.given_name (${WALLET_VALUES.given_name!.length} characters)`), provider.output);
  // The default offer requires the given and family name, so those are the values disclosed.
  for (const value of [WALLET_VALUES.given_name!, WALLET_VALUES.family_name!]) {
    assert.ok(!agentOutput.includes(value), `the agent's output contains the identity value "${value}"`);
    assert.ok(!provider.output.includes(value), `the provider printed the identity value "${value}" without --show-values`);
  }
  console.log("Demo end-to-end run: one booking completed over HTTP, one reservation, no identity values in the agent's output.");
} finally {
  for (const child of children) child.kill();
  rmSync(state, { recursive: true, force: true });
}
