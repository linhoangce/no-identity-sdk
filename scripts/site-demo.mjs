// Copies the web demo into the documentation site as a static page that replays
// examples/demo/web/recording.json. The output in docs/public/demo is generated; do not edit it.

import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const source = join(root, "examples", "demo", "web");
const target = join(root, "docs", "public", "demo");

if (!existsSync(join(source, "recording.json"))) {
  console.error("examples/demo/web/recording.json is missing. Run pnpm demo:record first.");
  process.exit(1);
}
rmSync(target, { recursive: true, force: true });
mkdirSync(target, { recursive: true });
// The page loads its files from playground/, as it does from the demo server.
cpSync(source, join(target, "playground"), { recursive: true, filter: path => !/(index\.html|tsconfig\.json)$/.test(path) });
const page = readFileSync(join(source, "index.html"), "utf8");
if (!page.includes('<html lang="en">')) throw new Error("examples/demo/web/index.html no longer starts with <html lang=\"en\">.");
writeFileSync(join(target, "index.html"), page.replace('<html lang="en">', '<html lang="en" data-mode="replay">'));
console.log(`Demo replay copied to ${target}.`);
