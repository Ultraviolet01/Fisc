// What a vault has already paid, read from the vault itself.
//
// An approved proposal is a payment: the contract settles the bill in the same transaction. So
// approvals are the record of what the owners have paid each payee, whatever happens to the
// agent's own state file. A payee approval alone is never counted as a payment.
//
// `bills()` and `proposals()` return everything open and the 50 newest closed. Older ones stay
// readable one by one, so nothing is ever out of reach: `unlisted` fetches the rest.

import type { Bill, Proposal, Vault } from "./vault.ts";
import { duplicateOf, unlisted, type Listed } from "./duplicate.ts";
import { recordPayment, type State } from "./config.ts";

/** A payment the owners approved. */
export interface Paid { id: number; bill: number; payee: string; amount: bigint; due: bigint }

const statusOf = (s: unknown) => {
  const v = typeof s === "object" && s && "tag" in s ? (s as { tag: string }).tag : s;
  return v === 1 || v === "Approved" ? "approved" : v === 2 || v === "Rejected" ? "rejected" : "open";
};

export const historyKey = (vault: string, payee: string) => `${vault}/${payee}`;

/**
 * Every payment the owners approved on this vault. Each is added to the payee's history the
 * first time it is seen, so the history follows the order things were paid in. A settled
 * proposal never changes, so it is remembered and not read again.
 */
export async function approvedPayments(vault: Pick<Vault, "id" | "proposal">, listed: Proposal[], state: State): Promise<Paid[]> {
  const seen = ((state.settled ??= {})[vault.id] ??= {});
  const older = await unlisted(listed, (id) => vault.proposal(id), (id) => id in seen);
  for (const p of [...older, ...listed].sort((a, b) => a.id - b.id)) {
    const status = statusOf(p.status);
    if (p.id in seen || status === "open") continue;
    seen[p.id] = status === "approved" ? [p.bill_id, p.payee, String(p.amount), String(p.due)] : 0;
    if (status === "approved") recordPayment(state, historyKey(vault.id, p.payee), BigInt(p.amount));
  }
  return Object.entries(seen).flatMap(([id, p]) => (p ? [{ id: Number(id), bill: p[0], payee: p[1], amount: BigInt(p[2]), due: BigInt(p[3]) }] : []));
}

/**
 * The bill this one looks like a copy of, or undefined: an earlier bill, or a later one the
 * owners have already paid. `bills` is every bill to compare with.
 */
export function copyOf(bill: Listed & { id: number }, bills: Bill[], paid: Paid[]): string | undefined {
  const earlier = bills.filter((b) => b.id < bill.id).map((b) => ({ ...b, due: b.next_due }));
  // As it was when it was paid: a repeating bill's due date has moved on since.
  const memo = new Map(bills.map((b) => [b.id, b.memo]));
  const later = paid.filter((p) => p.bill > bill.id && memo.has(p.bill)).map((p) => ({ id: p.bill, payee: p.payee, memo: memo.get(p.bill)!, amount: p.amount, due: p.due }));
  const twin = duplicateOf(bill, [...earlier, ...later]);
  return twin && `it has ${twin.why} as bill #${twin.of.id} "${twin.of.memo}"${twin.of.id > bill.id ? ", which you have paid" : ""}`;
}
