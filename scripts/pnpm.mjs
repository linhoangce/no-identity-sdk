// Runs pnpm with the given arguments from cmd, PowerShell or a POSIX shell.
// pnpm sets npm_execpath to its own entry point when it runs a package script, so nested calls
// reuse the pnpm that started them, whether it was launched directly or through Corepack.
// Outside a pnpm script the pnpm on PATH is used.

import { spawnSync } from "node:child_process";
import { basename } from "node:path";

const args = process.argv.slice(2);
const execPath = process.env.npm_execpath;
const startedByPnpm = execPath !== undefined && /^pnpm(\.[cm]?js|\.exe)?$/i.test(basename(execPath));

// The pnpm on PATH is a .cmd shim on Windows, which Node only starts through cmd.exe.
function quoteForCmd(arg) {
  if (/["%\r\n]/.test(arg)) throw new Error(`Cannot pass ${JSON.stringify(arg)} to pnpm through cmd.exe. Run the command through pnpm instead.`);
  return /^[\w@+:./\\-]+$/.test(arg) ? arg : `"${arg.replace(/\\+$/, "$&$&")}"`;
}

function run() {
  if (startedByPnpm && /\.[cm]?js$/i.test(execPath)) return spawnSync(process.execPath, [execPath, ...args], { stdio: "inherit" });
  if (startedByPnpm) return spawnSync(execPath, args, { stdio: "inherit" });
  if (process.platform === "win32") return spawnSync(["pnpm", ...args.map(quoteForCmd)].join(" "), { stdio: "inherit", shell: true });
  return spawnSync("pnpm", args, { stdio: "inherit" });
}

let result;
try {
  result = run();
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
if (result.error) {
  console.error(result.error.code === "ENOENT" ? "pnpm was not found. Install pnpm 9.4.0 and run this command again." : result.error.message);
  process.exit(1);
}
if (result.signal) process.kill(process.pid, result.signal);
process.exit(result.status ?? 1);
