// One round of the agent: look at every listed bill, pay what fits, hand the
// rest to the owner. The vault re-checks every payment whatever we decide here.

import { decide, short, type KnownPayee } from "./guard.ts";
import { historyOf, loadState, recordPayment, saveState } from "./config.ts";
import { notify } from "./telegram.ts";
import { explorer, refusal, type Vault } from "./vault.ts";

export const fmt = (stroops: bigint, decimals = 7) => {
  const neg = stroops < 0n;
  const s = (neg ? -stroops : stroops).toString().padStart(decimals + 1, "0");
  const whole = s.slice(0, -decimals);
  const frac = s.slice(-decimals).replace(/0+$/, "");
  return `${neg ? "-" : ""}${whole}${frac ? "." + frac : ""}`;
};

export interface RoundLine {
  bill: number;
  memo: string;
  action: string;
  reason: string;
  hash?: string;
}

export async function round(vault: Vault, known: KnownPayee[]): Promise<RoundLine[]> {
  const state = loadState();
  const lines: RoundLine[] = [];
  const bills = (await vault.bills()).filter((b) => b.active);
  for (const b of bills) {
    const check = await vault.check(b.id);
    const d = decide({ id: b.id, payee: b.payee, amount: b.amount, memo: b.memo }, check, known, historyOf(state, b.payee));
    const line: RoundLine = { bill: b.id, memo: b.memo, action: d.action, reason: d.reason };
    try {
      if (d.action === "pay") {
        const { hash } = await vault.pay(b.id);
        line.hash = hash;
        recordPayment(state, b.payee, b.amount);
        await notify(`Paid bill #${b.id} "${b.memo}": ${fmt(b.amount)} to ${short(b.payee)}\n${explorer(hash)}`);
      } else if (d.action === "propose") {
        const { hash, result } = await vault.propose(b.id, d.reason);
        line.hash = hash;
        await notify(
          `Needs you: bill #${b.id} "${b.memo}", ${fmt(b.amount)} to ${short(b.payee)}.\nWhy: ${d.detail}.\nProposal #${result}. Approve it in the dashboard with the owner's wallet.\n${explorer(hash)}`,
          [
            { text: `Reject #${result}`, data: `reject:${result}` },
            { text: "Block payee", data: `block:${b.payee}` },
          ],
        );
      } else if (d.alert) {
        await notify(`Refused bill #${b.id} "${b.memo}": ${d.reason}. Nothing was signed.`);
      }
    } catch (e) {
      const why = refusal(e);
      line.action = why.startsWith("AlreadyProposed") ? "waiting" : "refused";
      line.reason = why;
    }
    lines.push(line);
  }
  saveState(state);
  return lines;
}
