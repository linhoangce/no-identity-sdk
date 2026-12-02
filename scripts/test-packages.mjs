// Packs the five SDK packages, checks what the tarballs contain, installs them into a separate
// consumer project and runs and typechecks the packed walkthrough there.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

const root = realpathSync.native(resolve(dirname(fileURLToPath(import.meta.url)), ".."));
const PACKAGES = ["protocol", "agent", "mdoc-request", "mdoc-verifier", "booking-provider"];
const PACKED_PATH = /^package\/(package\.json|README\.md|LICENSE|dist\/[^ ]+\.(js|d\.ts))$/;

class Failure extends Error {}

function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Failure(`Command failed (${result.status ?? result.signal}): ${[command, ...args].join(" ")}`);
}

const pnpm = (...args) => run(process.execPath, [join(root, "scripts", "pnpm.mjs"), ...args]);

function scratchDirectory(args) {
  if (args.length === 0) return { scratch: mkdtempSync(join(tmpdir(), "sdk-packages-")), temporary: true };
  if (args.length === 1 && statSync(args[0], { throwIfNoEntry: false })?.isDirectory()) {
    const scratch = realpathSync.native(args[0]);
    const fromRoot = relative(root, scratch);
    const insideCheckout = fromRoot === "" || (!fromRoot.startsWith("..") && !isAbsolute(fromRoot));
    if (insideCheckout || readdirSync(scratch).length > 0) throw new Failure("Use an empty directory outside the SDK checkout.");
    return { scratch, temporary: false };
  }
  throw new Failure("Usage: test-packages.mjs [empty-output-directory]");
}

function paxPath(data) {
  let path;
  for (let offset = 0; offset < data.length;) {
    const space = data.indexOf(0x20, offset);
    const length = space < 0 ? NaN : Number(data.toString("latin1", offset, space));
    if (!Number.isInteger(length) || length <= space - offset + 1) throw new Failure("Malformed pax header in tarball");
    const record = data.toString("utf8", space + 1, offset + length - 1);
    const separator = record.indexOf("=");
    if (record.slice(0, separator) === "path") path = record.slice(separator + 1);
    offset += length;
  }
  return path;
}

function tarEntries(file) {
  const tar = gunzipSync(readFileSync(file));
  const entries = [];
  let longName;
  for (let offset = 0; offset + 512 <= tar.length;) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every(byte => byte === 0)) break;
    const text = (start, length) => {
      const field = header.subarray(start, start + length);
      const end = field.indexOf(0);
      return field.toString("utf8", 0, end < 0 ? length : end);
    };
    const octal = (start, length) => parseInt(text(start, length).trim() || "0", 8);
    const checksum = header.reduce((sum, byte, index) => sum + (index >= 148 && index < 156 ? 0x20 : byte), 0);
    if (header[124] & 0x80 || checksum !== octal(148, 8)) throw new Failure(`Cannot read tarball ${file}`);
    const size = octal(124, 12);
    const data = tar.subarray(offset + 512, offset + 512 + size);
    if (data.length !== size) throw new Failure(`Truncated tarball ${file}`);
    const type = String.fromCharCode(header[156] || 0x30);
    if (type === "x") longName = paxPath(data) ?? longName;
    else if (type === "L") longName = data.toString("utf8").replace(/\0+$/, "");
    else if (type !== "g" && type !== "K") {
      const prefix = text(345, 155);
      entries.push({ name: longName ?? (prefix ? `${prefix}/${text(0, 100)}` : text(0, 100)), data });
      longName = undefined;
    }
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  return entries;
}

function main() {
  const { scratch, temporary } = scratchDirectory(process.argv.slice(2));
  try {
    const artifactDir = join(scratch, "artifacts");
    const consumer = join(scratch, "consumer");
    mkdirSync(artifactDir);
    mkdirSync(consumer);
    copyFileSync(join(root, "docs", "examples", "packed-booking.mjs"), join(consumer, "booking.mjs"));

    for (const name of PACKAGES) pnpm("--dir", join(root, "packages", name), "pack", "--pack-destination", artifactDir);

    const artifacts = readdirSync(artifactDir).filter(file => file.endsWith(".tgz")).sort();
    const packed = artifacts.map(file => ({ file, entries: tarEntries(join(artifactDir, file)) }));
    const unexpected = packed.flatMap(({ file, entries }) => entries.filter(entry => !PACKED_PATH.test(entry.name)).map(entry => `${file}: ${entry.name}`));
    for (const path of unexpected) console.error(`Unexpected packed path: ${path}`);
    if (unexpected.length > 0) throw new Failure("Packed tarballs contain unexpected files.");

    const { devDependencies, packageManager } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    assert.equal(artifacts.length, 5);
    const packages = packed.map(({ file, entries }) => {
      const manifest = JSON.parse(entries.find(entry => entry.name === "package/package.json").data.toString("utf8"));
      assert.equal(manifest.private, undefined, `${manifest.name} must be publishable`);
      assert.equal(manifest.license, "Apache-2.0");
      for (const required of ["README.md", "LICENSE"]) assert(entries.some(entry => entry.name === `package/${required}`), `${manifest.name} is packed without ${required}`);
      return { file, manifest };
    });
    const versions = new Map(packages.map(({ manifest }) => [manifest.name, manifest.version]));
    for (const { manifest } of packages) {
      for (const [name, version] of Object.entries(manifest.dependencies ?? {})) {
        assert(!version.startsWith("workspace:"), `${manifest.name} has an unresolved workspace dependency`);
        if (name.startsWith("@no-identity/")) assert.equal(version, versions.get(name));
      }
    }
    const dependencies = Object.fromEntries(packages.map(({ file, manifest }) => [manifest.name, `file:../artifacts/${file}`]));
    writeFileSync(join(consumer, "package.json"), JSON.stringify({
      name: "packed-sdk-consumer", private: true, type: "module", packageManager, dependencies,
      devDependencies: { "@types/node": devDependencies["@types/node"] },
      pnpm: { overrides: dependencies },
    }));

    pnpm("--dir", consumer, "install", "--ignore-scripts", "--prefer-offline");
    run(process.execPath, ["booking.mjs"], consumer);
    const tsc = createRequire(join(root, "package.json")).resolve("typescript/bin/tsc");
    run(process.execPath, [tsc, "--allowJs", "--checkJs", "--noEmit", "--strict", "--skipLibCheck", "--target", "ES2022", "--module", "NodeNext", "booking.mjs"], consumer);
  } finally {
    if (temporary) {
      try {
        rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      } catch (error) {
        console.error(`Could not remove ${scratch}: ${error.message}`);
      }
    }
  }
}

try {
  main();
} catch (error) {
  console.error(error instanceof Failure ? error.message : error);
  process.exitCode = 1;
}
