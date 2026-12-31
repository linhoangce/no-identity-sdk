import { mkdirSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

// Workers Builds can launch Wrangler from the workspace root or from docs/.
// Wrangler requires a redirect alongside each discovered wrangler.jsonc.
if (process.env.WORKERS_CI === "1") {
  const config = resolve(import.meta.dirname, process.argv[2]);
  for (const root of [import.meta.dirname, resolve(import.meta.dirname, "..")]) {
    const directory = join(root, ".wrangler", "deploy");
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, "config.json"), JSON.stringify({ configPath: relative(directory, config) }));
  }
  console.log(`Workers Builds: selected ${config}`);
}
