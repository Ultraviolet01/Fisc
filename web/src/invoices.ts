// Several invoices at once: which files to take, reading them a few at a time, and turning
// each checked draft into a bill. No browser APIs, so it is unit-tested.

import { accountProblem, cleanAddress } from "./address.ts";
import { toUnits } from "./model";
import { sameInvoice, type Listed as Bill } from "../../agent/src/duplicate.ts";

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

/** A draft as the duplicate check reads it: a field not filled in yet, or not readable, is left out. */
const listed = (d: InvoiceDraft): Bill => {
  let amount: bigint | undefined;
  try { amount = toUnits(d.amount); } catch {}
  const at = Date.parse(`${d.due}T00:00:00Z`);
  return { payee: cleanAddress(d.payee), memo: d.memo, amount, due: Number.isNaN(at) ? undefined : BigInt(at / 1000) };
};
export type VaultBill = { payee: string; memo: string; amount?: bigint; next_due?: bigint };

/** Whether this bill looks like one already in the vault, in words, or null. */
export function inVault(d: InvoiceDraft, bills: VaultBill[]): string | null {
  if (!d.payee || !d.memo) return null;
  const mine = listed(d);
  for (const b of bills) {
    const why = sameInvoice(mine, { ...b, due: b.next_due });
    if (why) return `"${b.memo}" is already in your vault with ${why}`;
  }
  return null;
}

/** The same invoice earlier in this batch, or already in the vault, however it was edited (agent/src/duplicate.ts). */
export function duplicate(rows: Row[], i: number, bills: VaultBill[]): string | null {
  const d = rows[i].draft;
  if (rows[i].state !== "ready" || !d.payee || !d.memo) return null;
  const mine = listed(d);
  for (const r of rows.slice(0, i)) {
    const why = (r.state === "ready" || r.state === "added") && sameInvoice(mine, listed(r.draft));
    if (why) return `${r.file.name} has ${why}`;
  }
  return inVault(d, bills);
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
