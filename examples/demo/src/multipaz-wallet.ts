// A wallet built on the Multipaz library (interop/multipaz), driven over real HTTP: reads the
// provider's share page, hands its requests to Multipaz's wallet code and posts the response to
// the provider, as a browser would. It checks the bytes both sides exchange. It does not test a
// browser, a phone or the Multipaz app's screens. Needs a JDK, version 21 or later.

import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { stateDir, statePath } from "./shared.ts";

const harnessDir = fileURLToPath(new URL("../../../interop/multipaz", import.meta.url));
const libDir = join(harnessDir, "build", "install", "multipaz-wallet", "lib");
const exe = process.platform === "win32" ? ".exe" : "";
// A JAVA_HOME that points nowhere stops the Gradle wrapper even when java is on PATH.
const javaHome = process.env.JAVA_HOME && existsSync(join(process.env.JAVA_HOME, "bin", `java${exe}`)) ? process.env.JAVA_HOME : undefined;
const { JAVA_HOME: _, ...env } = process.env;
const javaEnv = { ...env, ...(javaHome ? { JAVA_HOME: javaHome } : {}) };

export const MULTIPAZ_HARNESS_IACA = "multipaz-harness-iaca.pem";
export const multipazWalletBuilt = () => existsSync(join(libDir, "multipaz-wallet.jar"));

/** Builds the wallet with the Gradle wrapper. The first run downloads Gradle and the Multipaz libraries. */
export function buildMultipazWallet(): void {
  const wrapper = process.platform === "win32" ? "gradlew.bat" : "sh ./gradlew";
  const result = spawnSync(`${wrapper} installDist --quiet --console=plain`, { cwd: harnessDir, env: javaEnv, stdio: "inherit", shell: true });
  if (result.error || result.status !== 0) throw new Error(`Could not build the Multipaz wallet in ${harnessDir}. It needs a JDK, version 21 or later, as "java" on PATH or in JAVA_HOME.`);
}

function run(command: "init" | "present", input = ""): Promise<{ code: number | null; stdout: string; stderr: string }> {
  if (!multipazWalletBuilt()) throw new Error('The Multipaz wallet is not built. Run "pnpm demo:multipaz init" first.');
  const child = spawn(javaHome ? join(javaHome, "bin", `java${exe}`) : "java", ["-cp", join(libDir, "*"), "org.noidentity.interop.multipaz.MainKt", command, stateDir], { env: javaEnv, stdio: ["pipe", "pipe", "pipe"] });
  let stdout = "", stderr = "";
  child.stdout.on("data", chunk => { stdout += chunk; });
  child.stderr.on("data", chunk => { stderr += chunk; });
  child.stdin.end(input);
  return new Promise((resolve, reject) => {
    child.on("error", () => reject(new Error('Could not start "java". The Multipaz wallet needs a JDK, version 21 or later.')));
    child.on("close", code => resolve({ code, stdout, stderr }));
  });
}

/** Creates the wallet's test IACA in the demo directory unless it is there, and returns the certificate file. */
export async function initMultipazWallet(): Promise<string> {
  const { code, stderr } = await run("init");
  if (code !== 0 || !existsSync(statePath(MULTIPAZ_HARNESS_IACA))) throw new Error(`The Multipaz wallet could not create its test IACA:\n${stderr}`);
  return statePath(MULTIPAZ_HARNESS_IACA);
}

export interface MultipazPresentation {
  /** Protocols the share page offered, in order. */
  offered: string[];
  /** The protocol Multipaz answered, when it produced a response. */
  protocol?: string;
  /** HTTP status of the provider's answer, when a response was posted. */
  status?: number;
  /** What the wallet logged, including why it refused a request. */
  walletLog: string;
}

/**
 * Reads a share page, lets Multipaz answer its requests and posts the response, as a browser would.
 * walletOrigin is the origin the wallet is told the page has, when it should differ from the real one.
 */
export async function presentMultipazCredential(shareUrl: string, walletOrigin?: string): Promise<MultipazPresentation> {
  const origin = new URL(shareUrl).origin;
  const page = await fetch(shareUrl).catch(() => { throw new Error(`Cannot reach ${origin}. Is "pnpm demo:provider" running?`); });
  if (page.status !== 200) throw new Error(`The share page answered HTTP ${page.status}. The link may have expired or already been used.`);
  const marker = (await page.text()).match(/<script id="wallet-request"[^>]*>([\s\S]*?)<\/script>/);
  if (!marker) throw new Error("The share page has no wallet request.");
  const requests = JSON.parse(marker[1]!) as { protocol: string; data: unknown }[];
  const offered = requests.map(entry => entry.protocol);
  const { code, stdout, stderr } = await run("present", JSON.stringify({ origin: walletOrigin ?? origin, requests }));
  if (code !== 0) return { offered, walletLog: stderr };
  const submission = JSON.parse(stdout) as { protocol: string; data: unknown };
  const response = await fetch(`${shareUrl}/response`, { method: "POST", headers: { "Content-Type": "application/json", Origin: origin }, body: JSON.stringify(submission) });
  return { offered, protocol: submission.protocol, status: response.status, walletLog: stderr };
}
