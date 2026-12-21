// fisc-agent: `round` (pay what fits), `bot` (Telegram guardian),
// `read-invoice <file>` (Claude reads an invoice into a draft bill),
// `status`, and `attack` (a hijacked agent key against the live vault).

import { knownPayees, need } from "./config.ts";
import { review, readInvoice } from "./invoice.ts";
import { round } from "./round.ts";
import { defaultReviewer } from "./review.ts";
import { handle, replyText, runBot, status } from "./bot.ts";
import { attack } from "./attack.ts";
import { Vault, explorer, refusal } from "./vault.ts";

const [cmd, arg, ...rest] = process.argv.slice(2);

/** "12.5" CUSD to stroops (7 decimals). */
const units = (v: string) => {
  if (!/^\d+(\.\d{1,7})?$/.test(v)) throw new Error(`bad amount ${v}`);
  const [w, f = ""] = v.split(".");
  return BigInt(w) * 10_000_000n + BigInt(f.padEnd(7, "0"));
};
const vaultId = () => need("FISC_VAULT");

try {
switch (cmd) {
  case "round": {
    const vault = await Vault.connect(vaultId(), need("AGENT_SECRET"));
    const lines = await round(vault, knownPayees(), { reviewer: defaultReviewer(), savings: process.env.FISC_SAVINGS });
    console.table(lines);
    break;
  }
  case "bot":
    await runBot(await Vault.connect(vaultId(), need("GUARDIAN_SECRET")), arg === "--once");
    break;
  case "guardian": // the bot's commands from a terminal: guardian /pause, /block G…, /reject 3
    console.log(replyText(await handle(await Vault.connect(vaultId(), need("GUARDIAN_SECRET")), [arg, ...rest].join(" "))));
    break;
  case "status":
    console.log(await status(await Vault.connect(vaultId())));
    break;
  case "review-bill": {
    // Claude's payment check alone, on sample bills: no keys, nothing on chain.
    const { readFileSync } = await import("node:fs");
    const { decide, Check } = await import("./guard.ts");
    const { reviewed, claudeReviewer } = await import("./review.ts");
    const cases = JSON.parse(readFileSync(arg ?? "examples/bills.json", "utf8"));
    const reviewer = claudeReviewer();
    for (const c of cases) {
      const bill = { ...c.bill, amount: units(c.bill.amount) };
      const hist = c.history.map(units);
      const before = decide(bill, Check.Ok, knownPayees(), hist);
      const after = await reviewed(before, bill, knownPayees(), hist, reviewer);
      console.log(JSON.stringify({ case: c.case, checks: before.action, after_claude: after.action, why: "detail" in after ? after.detail : after.reason }, null, 2));
    }
    break;
  }
  case "read-invoice": {
    if (!arg) throw new Error("usage: npm run read-invoice -- <invoice.pdf|png|jpg|txt>");
    const r = review(await readInvoice(arg), knownPayees());
    console.log(JSON.stringify(r, null, 2));
    break;
  }
  case "owner": {
    // The owner's own actions, signed with OWNER_SECRET. In production the
    // owner signs in a wallet; this is the same call from a terminal.
    // A multisig owner: OWNER_COSIGNERS="S…,S…" are the keys that meet its
    // threshold, and FEE_PAYER_SECRET pays for the transaction.
    const cosigners = (process.env.OWNER_COSIGNERS ?? "").split(",").filter(Boolean);
    const v = cosigners.length
      ? await Vault.connect(vaultId(), need("FEE_PAYER_SECRET"), cosigners)
      : await Vault.connect(vaultId(), need("OWNER_SECRET"));
    const [a, b, c, d] = rest;
    let r: { hash: string; result: unknown };
    switch (arg) {
      case "approve": r = await v.approve(Number(a)); break;
      case "unpause": r = await v.unpause(); break;
      case "approve-payee": r = await v.setPayee(a, "approved"); break;
      case "unblock-payee": r = await v.setPayee(a, "unknown"); break;
      case "add-bill": // <payee> <amount> <memo> [days until due] [period days]
        r = await v.addBill(a, units(b), BigInt(Number(rest[4] ?? 0) * 86400), BigInt(Math.floor(Date.now() / 1000) + Number(d ?? 0) * 86400), c);
        break;
      case "withdraw": r = await v.withdraw(a, units(b)); break;
      case "allow-target": r = await v.setTarget(a, true); break;
      case "forbid-target": r = await v.setTarget(a, false); break;
      case "recall": r = await v.recall(a, units(b)); break;
      case "renew-agent": // <G…> <days>
        r = await v.setAgent(a, BigInt(Math.floor(Date.now() / 1000) + Number(b) * 86400));
        break;
      default:
        throw new Error("owner approve <proposal> | unpause | approve-payee <G…> | unblock-payee <G…> | add-bill <G…> <amount> <memo> [days] [period days] | withdraw <G…> <amount>");
    }
    console.log(`done: ${r.result ?? ""} ${explorer(r.hash)}`);
    break;
  }
  case "attack":
    await attack(await Vault.connect(vaultId(), need("AGENT_SECRET")));
    break;
  default:
    console.log("usage: tsx src/main.ts round | bot | status | read-invoice <file> | attack | owner <action>");
    process.exitCode = 1;
}
} catch (e) {
  console.error(`refused: ${refusal(e)}`);
  process.exitCode = 1;
}
