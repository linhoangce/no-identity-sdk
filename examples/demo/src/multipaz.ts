// The Multipaz wallet on the command line: builds it, creates its test IACA, or answers the
// wallet request on a share page.

import { parseArgs } from "node:util";
import { buildMultipazWallet, initMultipazWallet, multipazWalletBuilt, presentMultipazCredential } from "./multipaz-wallet.ts";

const { values, positionals } = parseArgs({ allowPositionals: true, options: { origin: { type: "string" }, verbose: { type: "boolean", default: false }, help: { type: "boolean", default: false } } });
if (values.help || positionals.length !== 1) {
  console.log(`Usage: pnpm demo:multipaz init
       pnpm demo:multipaz <share-url> [--origin <url>] [--verbose]

init         Builds the wallet in interop/multipaz and writes its test IACA to the demo directory.
             Needs a JDK, version 21 or later. The first build downloads Gradle and the Multipaz libraries.
<share-url>  Answers the wallet request on a share page with a Multipaz test document.
             The provider must trust the wallet's test IACA; "init" prints the flag for that.
--origin     The origin the wallet is told the page has. Default: the origin of the share URL.
             Another value tests that a response is bound to the page that asked for it.
--verbose    Print what the wallet logged.

This runs Multipaz's wallet code without a browser or a phone. It checks the request and response
bytes, not the Digital Credentials API in a browser or the Multipaz app's screens.`);
  process.exit(values.help ? 0 : 1);
}

try {
  if (positionals[0] === "init") {
    if (!multipazWalletBuilt()) buildMultipazWallet();
    const anchor = await initMultipazWallet();
    console.log(`Multipaz wallet ready. Its test IACA is ${anchor}.`);
    console.log(`Start the provider with: --trust-anchor org.iso.18013.5.1.mDL=${anchor}`);
  } else {
    const result = await presentMultipazCredential(positionals[0]!, values.origin);
    if (values.verbose && result.walletLog) console.log(result.walletLog.trimEnd());
    if (result.status === undefined) throw new Error(`The Multipaz wallet did not answer the request (offered: ${result.offered.join(", ")}):\n${result.walletLog.trimEnd()}`);
    if (result.status !== 200) throw new Error(`The provider rejected the Multipaz response to ${result.protocol} (HTTP ${result.status}). Its log line "request_rejected" gives the reason.`);
    console.log(`Multipaz wallet: the provider accepted the identity (${result.protocol}). The agent can now complete the booking.`);
  }
} catch (error) {
  // Not process.exit: on Windows, Node aborts when it is called while a fetch connection is closing.
  console.error((error as Error).message);
  process.exitCode = 1;
}
