// Pure helpers for the dashboard: amounts, bill states, roles. No network.

export const DECIMALS = 7;

export function fmt(v: bigint, decimals = DECIMALS): string {
  const neg = v < 0n;
  const s = (neg ? -v : v).toString().padStart(decimals + 1, "0");
  const whole = BigInt(s.slice(0, -decimals)).toLocaleString("en-US");
  const frac = s.slice(-decimals).replace(/0+$/, "").slice(0, 2);
  return `${neg ? "-" : ""}${whole}${frac ? "." + frac : ""}`;
}

/** "1,240.5" or "1240.50" to base units; throws on anything else. */
export function toUnits(text: string, decimals = DECIMALS): bigint {
  const t = text.replace(/,/g, "").trim();
  if (!/^\d+(\.\d+)?$/.test(t)) throw new Error(`"${text}" is not an amount`);
  const [w, f = ""] = t.split(".");
  if (f.length > decimals) throw new Error(`at most ${decimals} decimals`);
  const v = BigInt(w) * 10n ** BigInt(decimals) + BigInt(f.padEnd(decimals, "0"));
  if (v <= 0n) throw new Error("the amount must be more than zero");
  return v;
}

/** The ledger an event cursor points at ("<ledger << 32 | position>-<index>"). */
export const cursorLedger = (cursor: string) => Number(BigInt(cursor.split("-")[0]) >> 32n);

/** A cash buffer may be zero; any other amount may not. */
export const bufferUnits = (text: string) => (/^0+(\.0*)?$/.test(text.trim()) ? 0n : toUnits(text));

export const CHECKS = [
  "Ok",
  "Paused",
  "NoSuchBill",
  "BillInactive",
  "NotDue",
  "PayeeBlocked",
  "NewPayee",
  "OverPaymentCap",
  "OverDailyCap",
  "BelowCashBuffer",
  "Arrears",
] as const;

/** What a check result means for the owner, in plain words, and its tone. */
export function checkLabel(code: number, due?: bigint, now = Math.floor(Date.now() / 1000)): { text: string; tone: "ok" | "wait" | "owner" | "stop" } {
  // The agent holds a buffer-breaking bill until it is due, then asks the owner.
  if (CHECKS[code] === "BelowCashBuffer" && due !== undefined && due > BigInt(now)) return { text: "Deferred: cash buffer", tone: "wait" };
  switch (CHECKS[code]) {
    case "Ok": return { text: "Agent will pay", tone: "ok" };
    case "NotDue": return { text: "Not due yet", tone: "wait" };
    case "BillInactive": return { text: "Paid / closed", tone: "wait" };
    case "Paused": return { text: "Vault paused", tone: "stop" };
    case "PayeeBlocked": return { text: "Payee blocked", tone: "stop" };
    case "NewPayee": return { text: "Needs you: payee not approved", tone: "owner" };
    case "OverPaymentCap": return { text: "Needs you: over per-payment cap", tone: "owner" };
    case "OverDailyCap": return { text: "Needs you: over 24h budget", tone: "owner" };
    case "BelowCashBuffer": return { text: "Needs you: would break cash buffer", tone: "owner" };
    case "Arrears": return { text: "Needs you: missed installments", tone: "owner" };
    default: return { text: `Unknown (${code})`, tone: "stop" };
  }
}

const REASONS: Record<string, string> = {
  lookalike: "Name looks like a payee you already pay, but the account is different",
  addrlook: "Account imitates one you already pay",
  duplicate: "Looks like an invoice you already listed",
  pressure: "Bill text reads like pressure or an instruction",
  firstpay: "First payment to this payee: approve it once, then bills like it are paid without asking",
  spike: "Over 25% above this payee's usual amount",
  newpayee: "Payee not approved yet",
  overcap: "Over the per-payment cap",
  overday: "Over the 24-hour budget",
  buffer: "Would leave less than the cash buffer",
  arrears: "More than one installment behind: you decide each missed one",
};
export const reasonText = (r: string) => REASONS[r] ?? r;
/** Reasons that point at fraud rather than a limit: shown in red, Approve asks twice. */
export const isFraudSignal = (r: string) => ["lookalike", "addrlook", "pressure"].includes(r);

export type Role = "owner" | "member" | "guardian" | "agent" | "viewer";
export function roleOf(address: string | undefined, v: { owner: string; guardian?: string; agent: string }, members: string[] = []): Role {
  if (!address) return "viewer";
  if (address === v.owner) return "owner";
  if (members.includes(address)) return "member";
  if (address === v.guardian) return "guardian";
  if (address === v.agent) return "agent";
  return "viewer";
}

export const short = (a: string) => (a.length > 12 ? `${a.slice(0, 4)}…${a.slice(-4)}` : a);

/** Enum values come back as numbers or `{ tag }` depending on how the spec encodes them. */
export function enumIndex(v: unknown, names: readonly string[]): number {
  if (typeof v === "number") return v;
  if (v && typeof v === "object" && "tag" in v) return names.indexOf(String((v as { tag: string }).tag));
  return -1;
}

export function dueText(due: bigint, now = Math.floor(Date.now() / 1000)): string {
  const d = Number(due) - now;
  const days = Math.round(Math.abs(d) / 86400);
  if (Math.abs(d) < 3600 * 12) return "due today";
  return d > 0 ? `due in ${days} day${days === 1 ? "" : "s"}` : `${days} day${days === 1 ? "" : "s"} overdue`;
}

const ERRORS = ["", "Paused", "NoSuchBill", "BillInactive", "NotDue", "PayeeBlocked", "NewPayee", "OverPaymentCap", "OverDailyCap", "BelowCashBuffer", "NoSuchProposal", "ProposalClosed", "ProposalStale", "AlreadyProposed", "BadAmount", "BadPolicy", "InsufficientFunds", "NotOwnerOrGuardian"];
/** A readable refusal from whatever the SDK or wallet threw. */
/** Readable text from anything thrown: Errors, strings, and the plain objects RPC and wallet libraries throw. */
function errorText(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (typeof e === "string") return e;
  if (e && typeof e === "object") {
    const o = e as Record<string, unknown>;
    for (const k of ["message", "error", "detail", "statusText"]) {
      const v = o[k];
      if (typeof v === "string" && v) return v;
      if (v && typeof v === "object" && typeof (v as { message?: unknown }).message === "string") return (v as { message: string }).message;
    }
    try {
      return JSON.stringify(e, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
    } catch {
      /* fall through */
    }
  }
  return String(e);
}

export function refusal(e: unknown): string {
  const t = errorText(e);
  const m = t.match(/Error\(Contract, #(\d+)\)/);
  // Error numbers belong to the contract that refused; only name them when the vault itself did.
  if (m && /HostError: Error\(Contract/.test(t) && /transfer|balance/.test(t) && Number(m[1]) >= 8 && Number(m[1]) <= 13 && !/OverDailyCap|NoSuchProposal/.test(t)) return `The token refused the transfer (#${m[1]}): check the balance and trustline`;
  if (m) return `The vault refused: ${ERRORS[Number(m[1])] ?? "error"} (#${m[1]})`;
  if (/declined|rejected by user|User declined/i.test(t)) return "You declined in the wallet";
  return t.split("\n")[0].slice(0, 220);
}

/** Who paid, from a `paid` event's topic: the vault tags it "agent" (Fisc alone) or "owner" (on approval). */
export const paidByAgent = (topic: unknown[]): boolean => String(topic[2] ?? "") === "agent";

/**
 * The treasury's balance over the last `rangeMs`, ending now: `count + 1` evenly spaced
 * moments plus a point just before and after every flow, each worked out as today's
 * total minus every flow after it. `flows` is newest first.
 */
export function balanceSamples(total: bigint, flows: { at: number; delta: bigint }[], rangeMs: number, now: number, count = 60): { t: number; v: bigint }[] {
  const ev = flows.filter((f) => f.at <= now).sort((a, b) => b.at - a.at);
  const pos = (v: bigint) => (v > 0n ? v : 0n);
  const out: { t: number; v: bigint }[] = [];
  for (let i = count; i >= 0; i--) {
    const t = now - (rangeMs * i) / count;
    let v = total;
    for (const f of ev) {
      if (f.at <= t) break;
      v -= f.delta;
    }
    out.push({ t, v: pos(v) });
  }
  const from = now - rangeMs;
  let after = total;
  for (const f of ev) {
    if (f.at <= from) break;
    const before = after - f.delta;
    out.push({ t: f.at, v: pos(after) }, { t: f.at - 1, v: pos(before) });
    after = before;
  }
  return out.sort((a, b) => a.t - b.t);
}
