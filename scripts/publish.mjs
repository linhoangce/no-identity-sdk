// Publishes the tarballs in the given directory to npm in dependency order.
// Re-runnable: a version already in the registry is skipped, so a re-run after a
// partial publish only finishes the remaining packages.
//
//   node scripts/publish.mjs <artifacts-directory> <version>

import { spawnSync } from "node:child_process";
import { join } from "node:path";

const ORDER = ["protocol", "mdoc-verifier", "mdoc-request", "agent", "booking-provider"];
const ALREADY = /previously published|cannot publish over|EPUBLISHCONFLICT/i;
const [dir, version] = process.argv.slice(2);
if (!dir || !version) {
  console.error("Usage: publish.mjs <artifacts-directory> <version>");
  process.exit(1);
}

const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function npm(args) {
  const result = spawnSync(npmCmd, args, { encoding: "utf8" });
  if (result.error) throw result.error;
  return { status: result.status ?? 1, output: `${result.stdout ?? ""}${result.stderr ?? ""}` };
}

for (const name of ORDER) {
  const pkg = `@no-identity/${name}@${version}`;
  if (npm(["view", pkg, "version"]).status === 0) {
    console.log(`${pkg} already published, skipping.`);
    continue;
  }
  const tarball = join(dir, `no-identity-${name}-${version}.tgz`);
  let published = false;
  for (let attempt = 1; attempt <= 3 && !published; attempt++) {
    const { status, output } = npm(["publish", tarball, "--access", "public", "--tag", "latest", "--provenance"]);
    process.stdout.write(output);
    published = status === 0 || ALREADY.test(output);
    if (!published && attempt < 3) sleep(15000);
  }
  if (!published) {
    console.error(`Could not publish ${pkg}.`);
    process.exit(1);
  }
}
