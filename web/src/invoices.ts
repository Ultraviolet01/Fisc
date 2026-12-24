// Several invoices at once: which files to take, reading them a few at a time, and turning
// each checked draft into a bill. No browser APIs, so it is unit-tested.

import { accountProblem, cleanAddress } from "./address.ts";
import { toUnits } from "./model";

export const INVOICE_MAX = 10;
export const INVOICE_BYTES = 3 * 1024 * 1024;

export type InvoiceDraft = { payee: string; amount: string; memo: string; due: string };
export type InvoiceReview = { verdict: "draft" | "hold"; flags: string[]; draft?: InvoiceDraft; invoice: { payee_name: string; amount: string; stellar_address: string } };

/** One file on its way to a bill. `include` is the owner's own choice; unset, a possible duplicate starts unticked. */
export interface Row {
  file: File;
  state: "reading" | "ready" | "held" | "failed" | "added";
  flags: string[];
  error?: string;
  draft: InvoiceDraft;
  include?: boolean;
}

export const newRow = (file: File): Row => ({ file, state: "reading", flags: [], draft: { payee: "", amount: "", memo: "", due: "" } });

/** Run `job` over the items, at most `width` at a time, in order of start. */
export async function eachOf<T>(items: T[], width: number, job: (item: T, i: number) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      await job(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, worker));
}

type Listed = { payee: string; memo: string };
const same = (a: Listed, b: Listed) => cleanAddress(a.payee) === cleanAddress(b.payee) && a.memo.trim().toLowerCase() === b.memo.trim().toLowerCase();

/** The same payee and bill name (it carries the invoice number) already in the vault, or earlier in this batch. */
export function duplicate(rows: Row[], i: number, bills: Listed[]): string | null {
  const d = rows[i].draft;
  if (rows[i].state !== "ready" || !d.payee || !d.memo) return null;
  const twin = rows.findIndex((r, j) => j < i && (r.state === "ready" || r.state === "added") && same(r.draft, d));
  if (twin >= 0) return `the same invoice as ${rows[twin].file.name}`;
  return bills.some((b) => same(b, d)) ? "a bill with this payee and name is already in your vault" : null;
}

/** The arguments for add_bill, or a plain reason why this draft is not ready. */
export function toBill(d: InvoiceDraft): { payee: string; amount: bigint; period: bigint; first_due: bigint; memo: string } {
  const memo = d.memo.trim(), payee = cleanAddress(d.payee);
  if (!memo) throw new Error("name the bill");
  if (memo.length > 200) throw new Error("the bill's name is over 200 characters");
  const problem = accountProblem(payee);
  if (problem) throw new Error(problem);
  const amount = toUnits(d.amount);
  const at = /^\d{4}-\d{2}-\d{2}$/.test(d.due) ? new Date(`${d.due}T00:00:00`).getTime() : NaN;
  if (Number.isNaN(at)) throw new Error("choose a due date");
  return { payee, amount, period: 0n, first_due: BigInt(Math.floor(at / 1000)), memo };
}
