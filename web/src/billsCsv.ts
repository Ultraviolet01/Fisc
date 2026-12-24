// Bulk import of bills from a CSV file: parsed and checked here, in full,
// before anything is signed. No browser APIs, so it is unit-tested.

import { toUnits } from "./model";
import { sameInvoice } from "../../agent/src/duplicate.ts";

export interface CsvBill {
  line: number;
  memo: string;
  payee: string;
  amount: bigint;
  /** Seconds since 1970, midnight UTC of the due date. */
  firstDue: bigint;
  /** Seconds between payments; 0 for once. */
  period: bigint;
}

export const CSV_MAX = 50;
export const CSV_TEMPLATE = "bill,payee,amount,due,repeats\nNorthwind Hosting monthly,GCFGWY7RQBGJFVCHFRLSV7V62YMB463JD2NOGS4ERR5VJSA5626KI7OO,2.40,2027-01-20,monthly\n";

const REPEATS: Record<string, number> = { "": 0, once: 0, weekly: 7, monthly: 30, "every 30 days": 30, yearly: 365, annual: 365, annually: 365 };

/** One CSV line into cells: commas, double-quoted cells, "" for a quote inside quotes. */
export function cells(line: string): string[] {
  const out: string[] = [];
  let cur = "", quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { out.push(cur.trim()); cur = ""; }
    else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

/** Every row checked; any error means nothing is imported, so a file never half-applies. */
export function parseBillsCsv(text: string, today = new Date().toISOString().slice(0, 10)): { bills: CsvBill[]; errors: string[] } {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).map((l, i) => ({ l, n: i + 1 })).filter((x) => x.l.trim());
  const errors: string[] = [];
  if (!lines.length) return { bills: [], errors: ["The file is empty"] };
  const head = cells(lines[0].l).map((h) => h.toLowerCase());
  const col = (names: string[]) => head.findIndex((h) => names.includes(h));
  const idx = { memo: col(["bill", "memo", "name", "description"]), payee: col(["payee", "account", "address"]), amount: col(["amount", "usdc"]), due: col(["due", "first due", "first_due", "date"]), repeats: col(["repeats", "every", "frequency"]) };
  for (const [k, v] of Object.entries(idx)) if (v < 0 && k !== "repeats") errors.push(`No "${k === "memo" ? "bill" : k}" column in the first line`);
  if (errors.length) return { bills: [], errors };
  const rows = lines.slice(1);
  if (rows.length > CSV_MAX) return { bills: [], errors: [`${rows.length} bills: import at most ${CSV_MAX} at a time`] };
  const bills: CsvBill[] = [];
  const seen = new Set<string>();
  for (const { l, n } of rows) {
    const c = cells(l);
    const memo = c[idx.memo] ?? "", payee = c[idx.payee] ?? "", amountText = c[idx.amount] ?? "", due = c[idx.due] ?? "", rep = (idx.repeats >= 0 ? c[idx.repeats] ?? "" : "").toLowerCase();
    const bad = (why: string) => errors.push(`Line ${n}: ${why}`);
    if (!memo) { bad("the bill has no name"); continue; }
    if (memo.length > 200) { bad("the bill's name is over 200 characters"); continue; }
    if (!/^G[A-Z2-7]{55}$/.test(payee)) { bad(`"${payee.slice(0, 20)}" is not a Stellar account (G…)`); continue; }
    let amount: bigint;
    try { amount = toUnits(amountText); } catch (e) { bad(`amount "${amountText}": ${e instanceof Error ? e.message : e}`); continue; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(due) || Number.isNaN(Date.parse(`${due}T00:00:00Z`))) { bad(`due date "${due}" is not YYYY-MM-DD`); continue; }
    if (due < today) { bad(`due date ${due} is in the past`); continue; }
    if (!(rep in REPEATS) && !/^\d+$/.test(rep)) { bad(`repeats "${rep}" is not once, weekly, monthly, yearly or a number of days`); continue; }
    const key = `${memo}|${payee}|${amount}|${due}`;
    if (seen.has(key)) { bad("the same bill appears twice"); continue; }
    seen.add(key);
    const days = rep in REPEATS ? REPEATS[rep] : Number(rep);
    bills.push({ line: n, memo, payee, amount, firstDue: BigInt(Date.parse(`${due}T00:00:00Z`) / 1000), period: BigInt(days * 86400) });
  }
  if (!bills.length && !errors.length) errors.push("No bills under the first line");
  return { bills: errors.length ? [] : bills, errors };
}

/** Whether row `i` looks like an earlier row, or a bill already in the vault, in words. Rows are not refused for it. */
export function csvDuplicate(rows: CsvBill[], i: number, vault: { payee: string; memo: string; amount?: bigint; next_due?: bigint }[]): string | null {
  const mine = { ...rows[i], due: rows[i].firstDue };
  for (const r of rows.slice(0, i)) {
    const why = sameInvoice(mine, { ...r, due: r.firstDue });
    if (why) return `line ${r.line} has ${why}`;
  }
  for (const b of vault) {
    const why = sameInvoice(mine, { ...b, due: b.next_due });
    if (why) return `"${b.memo}" is already in your vault with ${why}`;
  }
  return null;
}
