// coffer-agent: `round` (pay what fits), `bot` (Telegram guardian),
// `read-invoice <file>` (Claude reads an invoice into a draft bill),
// `status`, and `attack` (a hijacked agent key against the live vault).

import { knownPayees, need } from "./config.ts";
import { review, readInvoice } from "./invoice.ts";
import { round } from "./round.ts";
import { runBot, status } from "./bot.ts";
import { attack } from "./attack.ts";
import { Vault } from "./vault.ts";

const [cmd, arg] = process.argv.slice(2);
const vaultId = () => need("COFFER_VAULT");

switch (cmd) {
  case "round": {
    const vault = await Vault.connect(vaultId(), need("AGENT_SECRET"));
    const lines = await round(vault, knownPayees());
    console.table(lines);
    break;
  }
  case "bot":
    await runBot(await Vault.connect(vaultId(), need("GUARDIAN_SECRET")));
    break;
  case "status":
    console.log(await status(await Vault.connect(vaultId())));
    break;
  case "read-invoice": {
    if (!arg) throw new Error("usage: npm run read-invoice -- <invoice.pdf|png|jpg|txt>");
    const r = review(await readInvoice(arg), knownPayees());
    console.log(JSON.stringify(r, null, 2));
    break;
  }
  case "attack":
    await attack(await Vault.connect(vaultId(), need("AGENT_SECRET")));
    break;
  default:
    console.log("usage: tsx src/main.ts round | bot | status | read-invoice <file> | attack");
    process.exitCode = 1;
}
