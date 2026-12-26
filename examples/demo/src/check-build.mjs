// Check the workspace entry points before init's static imports try to load them.
import { existsSync } from "node:fs";

for (const name of ["@no-identity/protocol", "@no-identity/agent", "@no-identity/booking-provider"]) {
  if (!existsSync(new URL(import.meta.resolve(name)))) {
    console.error('The SDK is not built. Run "pnpm build" from the repository root, then retry "pnpm demo:init".');
    process.exit(1);
  }
}
