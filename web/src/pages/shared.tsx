// Helpers and cards shared by the app pages.

import type { CouncilSnapshot, Proposal, Signer, Snapshot, VaultEvent } from "../chain";
import { NAMES } from "../companies";
import type { Page } from "../Sidebar";
import { enumIndex, fmt, short, type Role, paidByAgent } from "../model";

export interface PageProps {
  vaultId: string;
  name: string;
  snap: Snapshot;
  council?: CouncilSnapshot;
  /** The vault's on-chain events, oldest first; null while loading or when the network cannot say. */
  events: VaultEvent[] | null;
  role: Role;
  /** Owner acts directly; a council member files a proposal for the same change. */
  canAct: boolean;
  signer?: Signer;
  busy: string | null;
  /** Sign one owner change on the vault (or file it with the council). */
  send: (label: string, method: string, args?: Record<string, unknown>, onSigned?: () => void) => Promise<boolean>;
  /** Sign a call on another contract as yourself, like a council vote. */
  call: (label: string, contractId: string, method: string, args?: Record<string, unknown>, onSigned?: () => void) => Promise<boolean>;
  reload: () => Promise<void>;
  go: (page: Page) => void;
  onSetLimits: () => void;
  onAddBill: () => void;
  onAddPayee: () => void;
  onDeposit: () => void;
  /** Set when this wallet alone owns the vault: take money out to it. */
  onWithdraw?: () => void;
  /** The same company's other vault: savings beside bills, or bills beside savings. */
  partner?: Snapshot;
  onOpenPartner?: () => void;
  /** Create a company that saves in Blend USDC. */
  onAddSavings?: () => void;
  onPauseToggle: () => void;
  onSignOut?: () => void;
}

export const EXPLORER = "https://stellar.expert/explorer/testnet";
export const contractUrl = (id: string) => `${EXPLORER}/contract/${id}`;
export const accountUrl = (id: string) => `${EXPLORER}/account/${id}`;

export const SYMBOL = "USDC";
export const usd = (raw: bigint) => fmt(raw);
export const amt = (raw: bigint) => `${fmt(raw)} ${SYMBOL}`;

/** A name for an address when the demo knows one; otherwise the address, short. */
export const who = (a: string) => NAMES[a] ?? short(a);

export const PSTATUS = ["Open", "Approved", "Rejected"] as const;
export const proposalStatus = (p: Proposal) => PSTATUS[enumIndex(p.status, PSTATUS)] ?? "Open";
export const PILL: Record<(typeof PSTATUS)[number], { label: string; cls: string }> = {
  Open: { label: "Needs approval", cls: "warn" },
  Approved: { label: "Paid", cls: "ok" },
  Rejected: { label: "Rejected", cls: "bad" },
};

export const billMemo = (s: Snapshot, billId: number) => s.bills.find((b) => b.id === billId)?.memo ?? `Bill #${billId}`;

/** Invested in yield targets (Blend), at today's value. */
export const invested = (s: Snapshot) => s.positions.reduce((t, [, v]) => t + BigInt(v), 0n);

export function ago(ms: number) {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}

export function when(ms: number) {
  return new Date(ms).toLocaleString("en-GB", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export const dateOf = (secs: bigint) => new Date(Number(secs) * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short" });

export function Head({ title, sub, children }: { title: string; sub: string; children?: React.ReactNode }) {
  return (
    <div className="head">
      <div>
        <h1 className="serif">{title}</h1>
        <p className="sub">{sub}</p>
      </div>
      {children && <div className="tools">{children}</div>}
    </div>
  );
}

export function Amount({ raw, size = "big", symbol = SYMBOL }: { raw: bigint; size?: "big" | "mid" | "huge"; symbol?: string }) {
  return (
    <div className={`${size} serif num`}>
      {usd(raw)}
      <small>{symbol}</small>
    </div>
  );
}

export function VaultCard({ p, selected, onClick }: { p: PageProps; selected?: boolean; onClick?: () => void }) {
  const s = p.snap;
  const empty = s.balance === 0n;
  const low = !empty && s.balance < s.policy.cash_buffer + s.dueSoon;
  return (
    <section className={`card card-pad wallet ${selected ? "selected" : ""}`} onClick={onClick}>
      <div className="w-top">
        <div>
          <b>{s.lending ? "Savings vault" : "Treasury vault"}</b>
          <span className="mono block">{short(p.vaultId)}</span>
        </div>
        <span className="tag">Stellar</span>
      </div>
      <Amount raw={s.balance} size="mid" />
      <div className="w-foot">
        <span className="small">{empty ? "Empty, waiting for a deposit" : `Buffer ${amt(s.policy.cash_buffer)}`}</span>
        <span className={`pill ${empty || low ? "warn" : "ok"}`}>{empty ? "Empty" : low ? (s.dueSoon > 0n ? "Below buffer + bills" : "Below buffer") : "Healthy"}</span>
      </div>
    </section>
  );
}

/** What each vault event means, in plain words. */
export function describeEvent(e: VaultEvent, s: Snapshot): { what: string; amount?: bigint; pill: { label: string; cls: string } } {
  const v = e.value as unknown;
  switch (e.kind) {
    case "paid": {
      const [payee, amount] = v as [string, bigint];
      return { what: `Paid ${billMemo(s, Number(e.topic[1]))} to ${who(payee)}`, amount: BigInt(amount), pill: paidByAgent(e.topic) ? { label: "Paid by Fisc", cls: "ok" } : { label: "Paid on approval", cls: "ok" } };
    }
    case "proposed": {
      const [payee, amount, reason] = v as [string, bigint, string];
      return { what: `Proposed paying ${who(payee)} (${reason})`, amount: BigInt(amount), pill: { label: "Waited for you", cls: "warn" } };
    }
    case "rejected":
      return { what: `Rejected proposal #${e.topic[1]}`, pill: { label: "Rejected", cls: "bad" } };
    case "bill": {
      const [payee, amount] = v as [string, bigint];
      return { what: `Listed bill #${e.topic[1]} to ${who(payee)}`, amount: BigInt(amount), pill: { label: "Bill listed", cls: "muted" } };
    }
    case "billupd":
      return { what: `Changed bill #${e.topic[1]}`, pill: { label: "Bill changed", cls: "muted" } };
    case "billdel":
      return { what: `Removed bill #${e.topic[1]}`, pill: { label: "Bill removed", cls: "muted" } };
    case "payee": {
      const status = enumIndex(v, ["Unknown", "Approved", "Blocked"]);
      return { what: `${status === 1 ? "Approved" : status === 2 ? "Blocked" : "Reset"} payee ${who(String(e.topic[1]))}`, pill: status === 2 ? { label: "Blocked", cls: "bad" } : { label: "Payee", cls: "muted" } };
    }
    case "policy":
      return { what: "Changed the limits", pill: { label: "Rules", cls: "muted" } };
    case "invest": {
      // Proof-gated vaults publish (amount, proven value at risk); older ones the amount alone.
      const amount = Array.isArray(v) ? (v as bigint[])[0] : (v as bigint);
      return { what: `Lent spare cash to ${who(String(e.topic[1]))}`, amount: BigInt(amount), pill: { label: "Earning yield", cls: "ok" } };
    }
    case "investp": {
      const [target, amount] = v as [string, bigint, bigint];
      return { what: `Proposed lending to ${who(String(target))}, with a risk proof (investment #${e.topic[1]})`, amount: BigInt(amount), pill: { label: "Waited for you", cls: "warn" } };
    }
    case "risk": {
      const [bps, lag] = Array.isArray(v) ? (v as number[]) : [NaN, NaN];
      return { what: `Risk check set: value at risk at most ${Number(bps) / 100}% of each investment, over ${lag}-step price moves`, pill: { label: "Rules", cls: "muted" } };
    }
    case "investr":
      return { what: `Rejected investment #${e.topic[1]}`, pill: { label: "Rejected", cls: "bad" } };
    case "recall":
      return { what: `Brought cash back from ${who(String(e.topic[1]))}`, amount: BigInt(v as bigint), pill: { label: "Back in vault", cls: "ok" } };
    case "withdraw":
      return { what: `Withdrew to ${who(String(e.topic[1]))}`, amount: BigInt(v as bigint), pill: { label: "Withdrawal", cls: "warn" } };
    case "pause":
      return { what: `Paused by ${who(String(e.topic[1]))}`, pill: { label: "Paused", cls: "bad" } };
    case "unpause":
      return { what: "Payments resumed", pill: { label: "Resumed", cls: "ok" } };
    case "owner":
      return { what: `Ownership moved to ${who(String(v))}`, pill: { label: "Owner", cls: "muted" } };
    case "agent": {
      // The value is (agent, expires): an expiry at or before the event means the owner switched the agent off.
      const exp = Array.isArray(v) ? Number((v as unknown[])[1]) * 1000 : NaN;
      return exp <= e.at ? { what: "Agent switched off", pill: { label: "Agent off", cls: "warn" } } : { what: "Agent key set or renewed", pill: { label: "Agent", cls: "muted" } };
    }
    case "target":
      return { what: `${v ? "Allowed" : "Removed"} ${who(String(e.topic[1]))} as a savings target`, pill: { label: "Rules", cls: "muted" } };
    case "guardian":
      return { what: "Guardian changed", pill: { label: "Rules", cls: "muted" } };
    default:
      return { what: e.kind, pill: { label: "Event", cls: "muted" } };
  }
}

/** Which USDC a vault holds: Circle's (bills) or Blend's test token (lending on Blend's testnet pool). */
export const tokenName = (token: string) =>
  token === "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA" ? "Circle USDC" : token === "CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU" ? "Blend test USDC" : "USDC";
