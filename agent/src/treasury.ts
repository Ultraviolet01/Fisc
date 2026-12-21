// What to do with idle cash this round. Pure, so it is tested without a chain.
// The vault re-checks: invest is refused above `spare`, recall only moves money home.

export type Move = { kind: "invest"; target: string; amount: bigint } | { kind: "recall"; target: string; amount: bigint } | { kind: "none"; why: string };

export interface TreasuryView {
  balance: bigint; // liquid, in the vault
  buffer: bigint;
  dueSoon: bigint; // bills due within 14 days
  spare: bigint; // the vault's own number: balance - buffer - dueSoon, floored at 0
  positions: { target: string; amount: bigint }[];
}

/** Invest only moves of at least `minMove`, to avoid fee churn; recall whatever bills need. */
export function planTreasury(v: TreasuryView, target: string | undefined, minMove: bigint): Move {
  const need = v.buffer + v.dueSoon - v.balance; // liquid shortfall for the next 14 days
  if (need > 0n) {
    const pos = [...v.positions].sort((a, b) => (a.amount > b.amount ? -1 : 1))[0];
    if (!pos || pos.amount === 0n) return { kind: "none", why: "short of cash for upcoming bills and nothing invested to bring back" };
    return { kind: "recall", target: pos.target, amount: need < pos.amount ? need : pos.amount };
  }
  if (!target) return { kind: "none", why: "no savings target configured" };
  if (v.spare < minMove) return { kind: "none", why: "spare cash below the minimum move" };
  return { kind: "invest", target, amount: v.spare };
}
