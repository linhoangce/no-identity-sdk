// Refreshes the local snapshot of the UCP 2026-08-25 schemas the checks validate against.
// This is the only part of the UCP experiment that uses the network; the demo and its tests
// read the snapshot and its manifest from disk. Run it with "pnpm --filter @no-identity/demo
// run ucp:schemas" and review the diff before keeping a refreshed snapshot.
//
// It downloads the published, versioned schema graph reachable from the checkout schema and the
// error response, and the REST OpenAPI description without the other capabilities it references
// (only its checkout operations and headers are used). It then compares every file with the
// source at the pinned release branch commit after the transform the publisher applies
// (versioned $id, absolute $ref, the release version stamped on capability schemas and on the
// OpenAPI info). It fails if any file differs in any other way.

import { createHash } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const UCP_VERSION = "2026-08-25";
const PUBLISHED = `https://ucp.dev/${UCP_VERSION}/`;
const UNVERSIONED = "https://ucp.dev/";
const REPOSITORY = "https://github.com/Universal-Commerce-Protocol/ucp";
const BRANCH = `release/${UCP_VERSION}`;
const COMMIT = "cfba1e743f3ef364657b9d4e414f973cadc76f9d";
const ROOTS = ["schemas/shopping/checkout.json", "schemas/common/types/error_response.json"];
const OPENAPI = "services/shopping/rest.openapi.json";
const directory = fileURLToPath(new URL(`./schemas/${UCP_VERSION}/`, import.meta.url));

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
function map(node: Json, visit: (key: string, value: Json) => Json): Json {
  if (Array.isArray(node)) return node.map(entry => map(entry, visit));
  if (node && typeof node === "object") return Object.fromEntries(Object.entries(node).map(([key, value]) => [key, visit(key, map(value, visit))]));
  return node;
}
function references(node: Json, base: string, found: Set<string>): void {
  if (Array.isArray(node)) node.forEach(entry => references(entry, base, found));
  else if (node && typeof node === "object") for (const [key, value] of Object.entries(node)) {
    if (key === "$ref" && typeof value === "string") {
      const url = new URL(value, base);
      url.hash = "";
      if (url.href.startsWith(PUBLISHED)) found.add(url.href.slice(PUBLISHED.length));
    } else references(value, base, found);
  }
}
async function text(url: string): Promise<string> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url} answered HTTP ${response.status}`);
  return response.text();
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const files = new Map<string, string>();
  const queue = [...ROOTS];
  while (queue.length) {
    const path = queue.shift()!;
    if (files.has(path)) continue;
    const body = await text(PUBLISHED + path);
    if (body.includes("\r")) throw new Error(`${path} has CR line endings; the snapshot stores LF files byte for byte.`);
    files.set(path, body);
    const found = new Set<string>();
    references(JSON.parse(body), PUBLISHED + path, found);
    queue.push(...[...found].filter(entry => !files.has(entry)));
  }
  files.set(OPENAPI, await text(PUBLISHED + OPENAPI));

  const differences: string[] = [];
  for (const [path, body] of files) {
    const published = JSON.parse(body) as Json;
    const source = JSON.parse(await text(`https://raw.githubusercontent.com/Universal-Commerce-Protocol/ucp/${COMMIT}/source/${path}`)) as Json & Record<string, Json>;
    const publishedBase = PUBLISHED + path, sourceBase = typeof source.$id === "string" ? source.$id : UNVERSIONED + path;
    const normalize = (node: Json, base: string, versioned: boolean) => map(node, (key, value) => {
      if ((key !== "$ref" && key !== "$id") || typeof value !== "string") return value;
      const absolute = new URL(value, base).href;
      return versioned ? absolute.replace(PUBLISHED, UNVERSIONED) : absolute;
    });
    const left = normalize(published, publishedBase, true) as Record<string, Json>;
    const right = normalize(source, sourceBase, false) as Record<string, Json>;
    // The publisher stamps capability schemas and the OpenAPI info with the release version.
    const stamped = path === OPENAPI ? left.info as Record<string, Json> : left, original = path === OPENAPI ? right.info as Record<string, Json> : right;
    if (stamped.version === UCP_VERSION && !("version" in original)) delete stamped.version;
    if (JSON.stringify(left) !== JSON.stringify(right)) differences.push(path);
  }
  if (differences.length) throw new Error(`The published schemas differ from ${BRANCH} at ${COMMIT}: ${differences.join(", ")}`);

  rmSync(directory, { recursive: true, force: true });
  const entries = [...files].sort(([a], [b]) => a.localeCompare(b)).map(([path, body]) => {
    const file = join(directory, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, body);
    return { path, url: PUBLISHED + path, sha256: createHash("sha256").update(body).digest("hex") };
  });
  const manifest = {
    ucp_version: UCP_VERSION,
    retrieved: new Date().toISOString().slice(0, 10),
    source: {
      published: PUBLISHED,
      repository: REPOSITORY,
      branch: BRANCH,
      commit: COMMIT,
      compared: "Each file equals source/<path> at the commit after resolving $id and $ref to absolute URLs and removing the version prefix, apart from the release version the publisher stamps on checkout.json and the OpenAPI info.",
    },
    license: { spdx: "Apache-2.0", url: `${REPOSITORY}/blob/${COMMIT}/LICENSE` },
    files: entries,
  };
  writeFileSync(join(directory, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  console.log(`Wrote ${entries.length} files and manifest.json to ${directory}`);
}
