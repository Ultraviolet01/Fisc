// One round of the agent: look at every listed bill, pay what fits, hand the
// rest to the owner. The vault re-checks every payment whatever we decide here.

import { decide, short, type KnownPayee } from "./guard.ts";
import { unlisted } from "./duplicate.ts";
import { approvedPayments, copyOf, historyKey } from "./ledger.ts";
import { noteOwn, takeOwn } from "./ownpay.ts";
import { reviewed, type Reviewer } from "./review.ts";
import { planTreasury } from "./treasury.ts";
import { firstRefusal, historyOf, loadState, recordPayment, saveState } from "./config.ts";
import { preparedFor, unevenAt, prove, proverAvailable, readWindow, recordPrices, valueAtRisk, withinLimit } from "./risk.ts";
import { notify } from "./telegram.ts";
import { explorer, investDeadline, PRICE_TTL, refusal, type Vault } from "./vault.ts";

export const fmt = (stroops: bigint, decimals = 7) => {
  const neg = stroops < 0n;
  const s = (neg ? -stroops : stroops).toString().padStart(decimals + 1, "0");
  const whole = s.slice(0, -decimals);
  const frac = s.slice(-decimals).replace(/0+$/, "");
  return `${neg ? "-" : ""}${whole}${frac ? "." + frac : ""}`;
};

/** The alert for a payment the agent will not make alone, in plain words. */
export const needsYou = (a: { bill: number; memo: string; amount: bigint; payee: string; why: string; proposal: string; hash: string }) =>
  [
    `Needs you: "${a.memo}"`,
    `${fmt(a.amount)} USDC to ${short(a.payee)}`,
    "",
    `Why I stopped: ${a.why.replace(/[.\s]+$/, "")}.`,
    "",
    `Nothing has been paid. It waits as proposal #${a.proposal} for bill #${a.bill}; only the owners can approve it, in the Fisc dashboard.`,
    explorer(a.hash),
  ].join("\n");

export interface RoundLine {
  bill: number;
  memo: string;
  action: string;
  reason: string;
  hash?: string;
}

export interface RoundOptions {
  reviewer?: Reviewer;
  /** The savings contract to park spare cash in; none means idle cash stays put. */
  savings?: string;
  /** Smallest amount worth moving, in base units. */
  minMove?: bigint;
  /** The prover job: no key, so only read, check and prove; propose and move nothing. */
  prepareOnly?: boolean;
  /** The agent's own past payments could not be read back yet: pay nothing on a history that may have holes. */
  historyUnread?: boolean;
  /** A bills round: bring savings home for bills, but leave investing (and its slow proof) to the invest run. */
  billsOnly?: boolean;
  /** The invest run: investing only. Recalls and payments belong to the bills round. */
  investOnly?: boolean;
}

/** For the keyless prover job: the treasury step's checks and proof, with nothing sent. */
export const prepareProof = (vault: Vault, opts: RoundOptions) => treasuryStep(vault, { ...opts, prepareOnly: true });

/** The invest run: record prices if they are old, and propose an investment if its proof is ready. Pays nothing. */
export const investRound = (vault: Vault, opts: RoundOptions) => treasuryStep(vault, { ...opts, investOnly: true });

export async function round(vault: Vault, known: KnownPayee[], opts: RoundOptions = {}): Promise<RoundLine[]> {
  const state = loadState();
  // Savings first: bring cash home for bills due soon, so they can be paid now.
  const lines: RoundLine[] = [...(await treasuryStep(vault, opts))];
  const now = BigInt(Math.floor(Date.now() / 1000));
  const listed = await vault.bills(); // active, and the 50 newest closed
  const bills = listed.filter((b) => b.active);
  // Bill and due date pairs the owners already rejected. New vaults settle these on
  // chain; older ones do not, so the agent itself never raises them again.
  const proposals = await vault.proposals();
  const rejected = rejectedDues(proposals);
  // What the owners paid by approving, from the vault itself. If it cannot be read the round stops here, before any payment.
  const approved = await approvedPayments(vault, proposals, state);
  if (!opts.historyUnread) takeOwn(state, vault.id);
  // Closed bills older than the vault's list, read once a round and only if something is about to be paid.
  let olderBills: Promise<typeof listed> | undefined;
  for (const b of bills) {
    const check = await vault.check(b.id);
    const view = { id: b.id, payee: b.payee, amount: b.amount, memo: b.memo, due: b.next_due };
    const hk = historyKey(vault.id, b.payee); // each vault keeps its own payment history
    const hist = historyOf(state, hk);
    let first = decide(view, check, known, hist, now, copyOf(view, listed, approved));
    if (opts.historyUnread && (first.action === "pay" || (first.action === "propose" && ["firstpay", "spike"].includes(first.reason)))) {
      lines.push({ bill: b.id, memo: b.memo, action: "error", reason: "the agent's own past payments could not be read back from the chain; not paid, retried next round" });
      continue;
    }
    if (first.action === "pay") {
      try {
        const older = await (olderBills ??= unlisted(listed, (id) => vault.bill(id)));
        if (older.length) first = decide(view, check, known, hist, now, copyOf(view, [...older, ...listed], approved));
      } catch (e) {
        lines.push({ bill: b.id, memo: b.memo, action: "error", reason: `older bills could not be read to check for a duplicate (${refusal(e)}); not paid, retried next round` });
        continue;
      }
    }
    const d = await reviewed(first, view, known, hist, opts.reviewer);
    const line: RoundLine = { bill: b.id, memo: b.memo, action: d.action, reason: d.reason };
    if (d.action === "propose" && rejected.has(`${b.id}:${b.next_due}`)) {
      line.action = "skip";
      line.reason = "rejected by the owners for this due date";
      lines.push(line);
      continue;
    }
    try {
      if (d.action === "pay") {
        const { hash } = await vault.pay(b.id);
        line.hash = hash;
        recordPayment(state, hk, b.amount);
        noteOwn(state, hash);
        await notify(`Paid bill #${b.id} "${b.memo}": ${fmt(b.amount)} to ${short(b.payee)}\n${explorer(hash)}`);
      } else if (d.action === "propose") {
        const { hash, result } = await vault.propose(b.id, d.reason);
        line.hash = hash;
        line.reason = `${d.reason}: ${d.detail}`;
        await notify(
          needsYou({ bill: b.id, memo: b.memo, amount: b.amount, payee: b.payee, why: d.detail, proposal: String(result), hash }),
          [
            { text: `Reject #${result}`, data: `reject:${result}` },
            { text: "Block payee", data: `block:${b.payee}` },
          ],
        );
      } else if (d.action === "defer") {
        line.reason = d.detail;
      } else if (d.alert) {
        // Once per bill, payee and reason: a blocked payee stays blocked, so later rounds stay quiet.
        if (firstRefusal(state, `${vault.id}/${b.id}/${b.payee}/${b.amount}/${d.reason}`)) {
          await notify(`Refused bill #${b.id} "${b.memo}": ${d.reason}. Nothing was signed. (Told once; remove the bill to stop it being checked.)`);
        }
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

/**
 * A vault with a risk policy invests only with a RISC Zero proof that the
 * amount's value at risk, on the price history recorded on chain, is inside the
 * owners' limit. Check it here first, then prove it; without a prover, do not try.
 */
export async function proveInvestment(
  vault: Vault,
  amount: bigint,
  deps: { readWindow: typeof readWindow; prove: typeof prove; proverAvailable: typeof proverAvailable; record?: (prices: string) => Promise<unknown>; now?: () => number } = {
    readWindow, prove, proverAvailable,
    record: vault.signer ? (p) => recordPrices(p, vault.signer!) : undefined,
  },
): Promise<{ proof?: { var: bigint; seal: Buffer }; skip?: string; pricesAt?: number }> {
  const r = await vault.risk();
  if (!r) return {};
  const now = (deps.now ?? (() => Date.now() / 1000))();
  let w = await deps.readWindow(r.prices);
  // The owners must approve within 2 hours of the proof's newest price, so prove
  // only on fresh prices: record Reflector's latest if ours are 10 minutes old,
  // and give up if they are still 30 minutes old (that leaves the owners 90 minutes).
  const newest = () => Number(w.at(-1)?.ts ?? 0);
  // A proof the prover job already made for this very window is used as it is: recording
  // a newer price first would change the window and void it.
  const ready = deps.prove === prove && preparedFor(w, amount, Number(r.limit_bps), Number(r.lag)) !== undefined;
  if (now - newest() > 600 && deps.record && !ready) {
    try {
      await deps.record(r.prices);
      w = await deps.readWindow(r.prices);
    } catch (e) {
      return { skip: `could not record fresh prices (${refusal(e)})` };
    }
  }
  if (now - newest() > 1800) return { skip: "the newest recorded price is over 30 minutes old, too old to leave the owners time to approve; Reflector has nothing newer" };
  const lag = Number(r.lag);
  // `lag` counts points as periods, so a window with a missing period would stretch the
  // risk horizon. Wait until the gap has rolled out of the window (4 hours at most).
  const gap = unevenAt(w);
  if (gap >= 0) return { skip: `the recorded prices are not evenly spaced (a Reflector period has no price, at point ${gap}); no proof until the gap leaves the window` };
  if (w.length < lag + 20) return { skip: `investing needs a proof, and only ${w.length} prices are recorded` };
  const v = valueAtRisk(w, amount, lag);
  if (!withinLimit(v, amount, Number(r.limit_bps))) return { skip: `value at risk ${fmt(v)} is over the owners' limit of ${Number(r.limit_bps) / 100}%` };
  if (!deps.proverAvailable()) return { skip: "investing needs a RISC Zero proof, and this run has no prover" };
  if (deps.prove === prove && process.env.FISC_PROOFS && !preparedFor(w, amount, Number(r.limit_bps), lag))
    return { skip: "the prover job made no proof for this price window and amount; the next invest run's prover job makes one" };
  const p = deps.prove(w, amount, Number(r.limit_bps), lag);
  return { proof: { var: BigInt(p.var), seal: Buffer.from(p.seal, "hex") }, pricesAt: newest() };
}

/** Park spare cash, or bring it home before bills fall due. */
async function treasuryStep(vault: Vault, opts: RoundOptions): Promise<RoundLine[]> {
  if (await vault.paused()) return [];
  // Every figure or none: a savings position that cannot be read is not an empty one. Treating it
  // as empty would skip a recall the bills need, so the step stops, says so, and the next round retries.
  let figures;
  try {
    figures = await Promise.all([vault.balance(), vault.policy(), vault.dueSoon(), vault.spare(), vault.positions()]);
  } catch (e) {
    const why = (e as Error).message.split("\n")[0].slice(0, 120);
    if (!opts.prepareOnly && !opts.investOnly) await notify(`Fisc could not check your spare cash this round: the Stellar server did not answer (${why}). Your money is safe and nothing moved. Fisc tries again next round; you need do nothing.`);
    return [{ bill: 0, memo: "idle cash", action: "error", reason: `treasury not checked, could not read cash or savings: ${why}; nothing moved, retried next round` }];
  }
  const [balance, policy, dueSoon, spare, positions] = figures;
  const move = planTreasury({ balance, buffer: policy.cash_buffer, dueSoon, spare, positions }, opts.savings, opts.minMove ?? 1_000n * 10_000_000n);
  const line: RoundLine = { bill: 0, memo: "idle cash", action: move.kind, reason: move.kind === "none" ? move.why : `${fmt(move.amount)} ${move.kind === "invest" ? "to" : "from"} ${short(move.target)}` };
  try {
    if (move.kind === "invest" && opts.billsOnly) {
      line.action = "none";
      line.reason += " could be invested; the separate invest run proves and proposes it";
    } else if (move.kind === "invest") {
      // Proof-gated vaults: the agent only proposes, and only one at a time.
      if (await vault.risk()) {
        const open = await vault.openInvestment();
        // A proposal past its approval window is not waiting any more (older vault code still lists it).
        if (open && Date.now() / 1000 < investDeadline(open)) {
          line.action = "none";
          line.reason = `investment #${open.id} (${fmt(open.amount)}) is waiting for the owners`;
          return [line];
        }
        // A rejection holds for a day: the agent does not ask again every round.
        const last = await vault.lastInvestment();
        if (last && investRejected(last.status) && Date.now() / 1000 < Number(last.at) + 86_400) {
          line.action = "none";
          line.reason = `the owners rejected investment #${last.id}; asking again after a day`;
          return [line];
        }
      }
      const gated = await proveInvestment(vault, move.amount);
      if (gated.skip) {
        line.action = "none";
        line.reason = gated.skip;
        return [line];
      }
      if (gated.proof && opts.prepareOnly) {
        line.action = "prepared";
        line.reason += `, value at risk ${fmt(gated.proof.var)} proven; the agent's job proposes it`;
        return [line];
      }
      if (gated.proof) {
        const p = await vault.proposeInvest(move.target, move.amount, gated.proof);
        line.hash = p.hash;
        line.action = "propose";
        line.reason += `, value at risk ${fmt(gated.proof.var)} proven; investment #${p.id} waits for the owners`;
        await notify(
          `Proposed investment #${p.id}: ${fmt(move.amount)} of spare cash to ${short(move.target)}. A RISC Zero proof puts its value at risk at ${fmt(gated.proof.var)}, inside your limit. Nothing moves until the owners approve (approve_invest ${p.id}); it lapses at ${new Date(((gated.pricesAt ?? Date.now() / 1000) + PRICE_TTL) * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC.\n${explorer(p.hash)}`,
          [{ text: `Approve investment #${p.id}`, data: `approveinv:${p.id}` }, { text: `Reject investment #${p.id}`, data: `rejectinv:${p.id}` }],
        );
      } else {
        // Current vault code has no unguarded invest: without a risk policy it cannot invest at all.
        line.action = "none";
        line.reason = "no risk policy on this vault, so spare cash stays put (the owners set one to allow investing)";
      }
    } else if (move.kind === "recall" && (opts.prepareOnly || opts.investOnly)) {
      line.action = "none";
      line.reason += " is needed for bills (the bills round brings it back)";
    } else if (move.kind === "recall") {
      line.hash = (await vault.recall(move.target, move.amount)).hash;
      await notify(`Brought ${fmt(move.amount)} back from savings for upcoming bills.\n${explorer(line.hash)}`);
    }
  } catch (e) {
    line.action = "refused";
    line.reason = refusal(e);
  }
  return [line];
}

export const investRejected = (s: unknown) => (typeof s === "object" && s && "tag" in s ? (s as { tag: string }).tag : s) === "Rejected" || s === 2;

/** "bill:due" for every proposal the owners or the guardian rejected. */
export function rejectedDues(proposals: { bill_id: number; due: bigint | number; status: unknown }[]): Set<string> {
  const tag = (s: unknown) => (typeof s === "object" && s && "tag" in s ? (s as { tag: string }).tag : String(s));
  return new Set(proposals.filter((p) => tag(p.status) === "Rejected" || p.status === 2).map((p) => `${p.bill_id}:${p.due}`));
}
