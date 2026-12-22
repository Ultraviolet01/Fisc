// The treasury report: the rows of each sheet in the Excel export, built from
// the vault's live data. No network or browser APIs here, so it is unit-tested.

import type { Snapshot, VaultEvent } from "./chain";
import { DECIMALS, checkLabel, enumIndex, paidByAgent, reasonText } from "./model";

export type Cell = string | number | null;
export interface Sheet {
  name: string;
  /** Column headers and widths (characters); money columns get two decimals, negatives in red. */
  columns: { header: string; width: number; money?: boolean }[];
  rows: Cell[][];
}

/** A token movement into (+) or out of (−) the vault, as read from the token's own events. */
export interface Flow {
  at: number;
  delta: bigint;
  peer: string;
  tx: string;
}

export interface Range {
  from: number | null;
  to: number | null;
}

export interface ReportInput {
  vaultId: string;
  company: string;
  tokenName: string;
  snap: Snapshot;
  /** The vault's own events, oldest first; null when the network could not say. */
  events: VaultEvent[] | null;
  /** Token movements, any order; null when the network could not say. */
  flows: Flow[] | null;
  /** The council that owns the vault, if one does. */
  council?: { id: string; members: string[]; threshold: number } | null;
  /** The separate lending vault (Blend) shown in Wallets, if any. */
  lending?: { id: string; name: string; balance: bigint; lent: bigint } | null;
  name: (address: string) => string;
  now: number;
  range?: Range;
}

const EXPLORER_TX = "https://stellar.expert/explorer/testnet/tx/";
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const iso = (ms: number) => new Date(ms).toISOString().replace("T", " ").slice(0, 16);
/** Base units to a plain number for a cell. 7 decimals: whole cents and below stay exact in a double up to ~900 billion. */
export const units = (raw: bigint) => Number(raw) / 10 ** DECIMALS;

/** "2026-12-01 to present", "All time", ... */
export function periodLabel(r?: Range): string {
  if (!r || (r.from === null && r.to === null)) return "All time";
  return `${r.from === null ? "Start" : day(r.from)} to ${r.to === null ? "present" : day(r.to)}`;
}

const PSTATUS = ["Waiting for the owner", "Approved and paid", "Rejected"] as const;

/** What a token movement was, from the vault event in the same transaction. */
export function movementOf(f: Flow, byTx: Map<string, VaultEvent[]>, owner: string, name: (a: string) => string): { movement: string; by: string } {
  const evs = byTx.get(f.tx) ?? [];
  const kinds = evs.map((e) => e.kind);
  if (f.delta > 0n) {
    if (kinds.includes("recall")) return { movement: "From lending (recall)", by: "Fisc, bringing cash back for bills" };
    if (!f.peer) return { movement: "Deposit (minted by Circle CCTP)", by: "Circle's CCTP, from another chain" };
    return { movement: "Deposit", by: name(f.peer) };
  }
  const paid = evs.find((e) => e.kind === "paid");
  if (paid) return { movement: "Bill payment", by: paidByAgent(paid.topic) ? "Fisc alone, inside the caps" : `Approved by the owner (${name(owner)})` };
  const inv = evs.find((e) => e.kind === "invest");
  if (inv) return { movement: "To lending (invest)", by: Array.isArray(inv.value) ? `The owners (${name(owner)}), on Fisc's proposal with a risk proof` : "Fisc, spare cash only" };
  if (kinds.includes("withdraw")) return { movement: "Owner withdrawal", by: name(owner) };
  return { movement: "Out", by: "Unknown" };
}

export function buildReport(r: ReportInput): Sheet[] {
  const { snap: s, now, name } = r;
  const sym = "USDC";
  const range = r.range ?? { from: null, to: null };
  const inRange = (ms: number) => (range.from === null || ms >= range.from) && (range.to === null || ms <= range.to);
  const events = (r.events ?? []).filter((e) => inRange(e.at));
  const byTx = new Map<string, VaultEvent[]>();
  for (const e of r.events ?? []) byTx.set(e.tx, [...(byTx.get(e.tx) ?? []), e]);
  const memo = (id: number) => s.bills.find((b) => b.id === id)?.memo ?? `Bill #${id}`;

  // ---------------------------------------------------------------- ledger
  const flows = (r.flows ?? []).filter((f) => inRange(f.at)).sort((a, b) => a.at - b.at);
  let deposits = 0n, paidOut = 0n;
  const ledger: Cell[][] = flows.map((f) => {
    const m = movementOf(f, byTx, s.owner, name);
    if (m.movement.startsWith("Deposit")) deposits += f.delta;
    if (m.movement === "Bill payment") paidOut -= f.delta;
    return [iso(f.at), m.movement, units(f.delta), sym, f.peer ? name(f.peer) : "", f.peer, m.by, f.tx, EXPLORER_TX + f.tx];
  });

  // -------------------------------------------------------------- activity
  const activity: Cell[][] = [];
  let alone = 0, approved = 0, proposed = 0, rejected = 0;
  for (const e of events) {
    const v = e.value as unknown;
    let what = "", type = "", amount: number | null = null, decided = "", rule = "", why = "";
    switch (e.kind) {
      case "paid": {
        const [payee, a] = v as [string, bigint];
        const agent = paidByAgent(e.topic);
        agent ? alone++ : approved++;
        what = `Paid ${memo(Number(e.topic[1]))} to ${name(payee)}`; type = "Payment"; amount = units(BigInt(a));
        decided = agent ? "Fisc alone" : "The owner"; rule = agent ? "Listed bill, approved payee, inside the caps and the buffer" : "Owner approval";
        why = agent ? "Inside every rule the owner set" : "The owner approved it, so the caps and the buffer did not apply";
        break;
      }
      case "proposed": {
        const [payee, a, reason] = v as [string, bigint, string];
        proposed++;
        what = `Asked the owner to pay ${name(payee)}`; type = "Proposal"; amount = units(BigInt(a));
        decided = "Waiting for the owner"; rule = "Outside what Fisc may pay alone"; why = reasonText(String(reason));
        break;
      }
      case "rejected": rejected++; what = `Rejected proposal #${e.topic[1]}`; type = "Decision"; decided = "The owner or guardian"; break;
      case "invest": {
        // Proof-gated vaults publish (amount, proven value at risk) and lend only on the owners' approval.
        const proven = Array.isArray(v);
        what = `Lent spare cash to ${name(String(e.topic[1]))}`; type = "Lending"; amount = units(BigInt(proven ? (v as bigint[])[0] : (v as bigint)));
        decided = proven ? "The owners, on Fisc's proposal" : "Fisc alone";
        rule = proven ? "Only spare cash, to an allowed target, with a risk proof inside the owners' limit" : "Only spare cash, only to a target the owner allowed";
        why = "Balance above the buffer and the next 14 days of bills"; break;
      }
      case "recall": what = `Brought cash back from ${name(String(e.topic[1]))}`; type = "Lending"; amount = units(BigInt(v as bigint)); decided = "Fisc or the owner"; rule = "The vault's balance must rise by exactly this"; break;
      case "withdraw": what = `Withdrew to ${name(String(e.topic[1]))}`; type = "Withdrawal"; amount = units(BigInt(v as bigint)); decided = "The owner"; break;
      case "bill": { const [payee, a] = v as [string, bigint]; what = `Listed bill #${e.topic[1]} to ${name(payee)}`; type = "Rule change"; amount = units(BigInt(a)); decided = "The owner"; break; }
      case "billupd": what = `Changed bill #${e.topic[1]}`; type = "Rule change"; decided = "The owner"; break;
      case "billdel": what = `Removed bill #${e.topic[1]}`; type = "Rule change"; decided = "The owner"; break;
      case "payee": { const st = enumIndex(v, ["Unknown", "Approved", "Blocked"]); what = `${st === 1 ? "Approved" : st === 2 ? "Blocked" : "Reset"} payee ${name(String(e.topic[1]))}`; type = "Rule change"; decided = st === 2 ? "The owner or guardian" : "The owner"; break; }
      case "policy": what = "Changed the limits"; type = "Rule change"; decided = "The owner"; break;
      case "pause": what = `Paused by ${name(String(e.topic[1]))}`; type = "Safety"; decided = name(String(e.topic[1])); break;
      case "unpause": what = "Payments resumed"; type = "Safety"; decided = "The owner"; break;
      case "agent": { const exp = Array.isArray(v) ? Number((v as unknown[])[1]) * 1000 : NaN; what = exp <= e.at ? "Agent switched off" : `Agent key set or renewed, until ${day(exp)}`; type = "Rule change"; decided = "The owner"; break; }
      case "target": what = `${v ? "Allowed" : "Removed"} ${name(String(e.topic[1]))} as a savings target`; type = "Rule change"; decided = "The owner"; break;
      case "guardian": what = "Guardian changed"; type = "Rule change"; decided = "The owner"; break;
      case "owner": what = `Ownership moved to ${name(String(v))}`; type = "Rule change"; decided = "The owner (and the new owner)"; break;
      default: what = e.kind; type = "Event";
    }
    activity.push([activity.length + 1, iso(e.at), what, type, amount, amount === null ? "" : sym, decided, rule, why, e.tx, EXPLORER_TX + e.tx]);
  }

  // -------------------------------------------------------------- payments
  const nowS = Math.floor(now / 1000);
  const open = new Map(s.proposals.filter((p) => enumIndex(p.status, ["Open", "Approved", "Rejected"]) === 0).map((p) => [p.bill_id, p]));
  const payments: Cell[][] = [...s.bills]
    .sort((a, b) => Number(a.next_due - b.next_due))
    .map((b) => {
      const p = open.get(b.id);
      const status = !b.active ? "Paid / closed" : p ? `Waiting for the owner (proposal #${p.id}: ${reasonText(p.reason)})` : checkLabel(s.checks[b.id] ?? -1, b.next_due, nowS).text;
      const every = Number(b.period) / 86400;
      const repeats = every === 0 ? "Once" : every === 7 ? "Weekly" : every === 30 ? "Every 30 days" : every === 365 ? "Yearly" : `Every ${every} days`;
      const payee = s.payees[b.payee] === 1 ? "Approved" : s.payees[b.payee] === 2 ? "Blocked" : "Not approved";
      return [b.active ? day(Number(b.next_due) * 1000) : "", b.memo, name(b.payee), b.payee, payee, units(b.amount), sym, repeats, status, `#${b.id}`];
    });

  // --------------------------------------------------------------- wallets
  const lent = s.positions.reduce((t, [, v]) => t + BigInt(v), 0n);
  const buffer = s.policy.cash_buffer;
  const wallets: Cell[][] = [["Bills vault (Stellar)", r.vaultId, units(s.balance), r.tokenName, units(buffer), units(s.balance > buffer ? s.balance - buffer : 0n), `Pays the listed bills; ${units(s.dueSoon)} ${sym} due within 14 days`]];
  for (const [target, v] of s.positions) wallets.push([`Lent to ${name(target)}`, target, units(BigInt(v)), r.tokenName, null, null, "Comes back to the vault before bills are due"]);
  if (r.lending) wallets.push([`Lending vault: ${r.lending.name}`, r.lending.id, units(r.lending.balance), "Blend test USDC", null, null, `${units(r.lending.lent)} lent on Blend's testnet pool (Blend lends only its own test token)`]);

  // --------------------------------------------------------------- summary
  const count = (i: number) => s.proposals.filter((p) => enumIndex(p.status, ["Open", "Approved", "Rejected"]) === i).length;
  const p = s.policy;
  const summary: Cell[][] = [
    [`Fisc treasury report: ${r.company}`, ""],
    ["Period", periodLabel(range)],
    ["Generated", `${iso(now)} UTC`],
    ["Vault", r.vaultId],
    ["Money", r.tokenName],
    ["Owner", r.council ? `${r.council.id} (council: ${r.council.members.length} members, ${r.council.threshold} to approve)` : s.owner],
    ["", ""],
    ["Balances (now)", ""],
    [`Cash in the vault (${sym})`, units(s.balance)],
    [`Lent from this vault (${sym})`, units(lent)],
    [`Total treasury (${sym})`, units(s.balance + lent)],
    [`Due within 14 days (${sym})`, units(s.dueSoon)],
    [`Spare above buffer and bills (${sym})`, units(s.spare)],
    ["", ""],
    ["Activity in the period", ""],
    ["Paid by Fisc alone", alone],
    ["Paid on the owner's approval", approved],
    ["Proposed to the owner", proposed],
    ["Rejected", rejected],
    [`Deposited (${sym})`, units(deposits)],
    [`Paid out for bills (${sym})`, units(paidOut)],
    ["", ""],
    ["Rules", ""],
    [`Per-payment cap (${sym})`, units(p.per_payment_cap)],
    [`24-hour budget (${sym})`, units(p.daily_cap)],
    [`Spent in the last 24 hours (${sym})`, units(s.spentToday)],
    [`Cash buffer (${sym})`, units(buffer)],
    ["Payments", s.paused ? "Paused" : "Running"],
    ["Approved payees", Object.values(s.payees).filter((x) => x === 1).length],
    ["Blocked payees", Object.values(s.payees).filter((x) => x === 2).length],
    ["Agent's key", Number(s.agentExpires) <= nowS ? "Switched off" : `Valid until ${day(Number(s.agentExpires) * 1000)}`],
    ["Open proposals now", count(0)],
  ];
  if (r.events === null || r.flows === null) summary.push(["", ""], ["Note", "The network could not be read in full, so Activity or Ledger may be missing rows."]);
  summary.push(["", ""], ["Note", "Stellar's RPC keeps about 7 days of events, so Activity and Ledger cover at most the last 7 days. Every row links to its transaction."]);

  const money = true;
  return [
    { name: "Summary", columns: [{ header: "", width: 40 }, { header: "", width: 60 }], rows: summary },
    {
      name: "Activity",
      columns: [
        { header: "#", width: 5 }, { header: "When (UTC)", width: 17 }, { header: "What happened", width: 44 }, { header: "Type", width: 12 },
        { header: "Amount", width: 12, money }, { header: "Token", width: 7 }, { header: "Decided by", width: 22 }, { header: "Rule checked", width: 40 },
        { header: "Why", width: 50 }, { header: "Transaction", width: 66 }, { header: "Link", width: 12 },
      ],
      rows: activity,
    },
    {
      name: "Payments",
      columns: [
        { header: "Next due", width: 11 }, { header: "Bill", width: 34 }, { header: "Payee", width: 24 }, { header: "Account", width: 58 }, { header: "Payee status", width: 13 },
        { header: "Amount", width: 12, money }, { header: "Token", width: 7 }, { header: "Repeats", width: 14 }, { header: "Status", width: 44 }, { header: "Bill", width: 6 },
      ],
      rows: payments,
    },
    {
      name: "Ledger",
      columns: [
        { header: "When (UTC)", width: 17 }, { header: "Movement", width: 22 }, { header: "Amount", width: 12, money }, { header: "Token", width: 7 },
        { header: "Counterparty", width: 24 }, { header: "Account", width: 58 }, { header: "By", width: 34 }, { header: "Transaction", width: 66 }, { header: "Link", width: 12 },
      ],
      rows: ledger,
    },
    {
      name: "Wallets",
      columns: [
        { header: "Wallet", width: 34 }, { header: "Address", width: 58 }, { header: "Balance", width: 12, money }, { header: "Token", width: 16 },
        { header: "Cash buffer", width: 12, money }, { header: "Above buffer", width: 12, money }, { header: "Note", width: 64 },
      ],
      rows: wallets,
    },
  ];
}

