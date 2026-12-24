// Off-chain checks the agent runs before it pays anything alone.
//
// These can only make the agent stricter: a flag turns a payment the vault
// would allow into a proposal for the owner. They never turn a refusal into a
// payment, and the vault enforces its own rules whatever this file decides.

/** What the vault's `check(bill_id)` returns, in the contract's order. */
export const Check = {
  Ok: 0,
  Paused: 1,
  NoSuchBill: 2,
  BillInactive: 3,
  NotDue: 4,
  PayeeBlocked: 5,
  NewPayee: 6,
  OverPaymentCap: 7,
  OverDailyCap: 8,
  BelowCashBuffer: 9,
  Arrears: 10,
} as const;
export type CheckCode = (typeof Check)[keyof typeof Check];
export const checkName = (c: number) => Object.entries(Check).find(([, v]) => v === c)?.[0] ?? `Unknown(${c})`;

export interface KnownPayee {
  name: string;
  address: string;
}

export interface BillView {
  id: number;
  payee: string;
  amount: bigint;
  memo: string;
  /** When the bill falls due, in unix seconds. The vault offers it up to 3 days early. */
  due?: bigint;
}

export type Decision =
  | { action: "pay"; reason: string }
  | { action: "propose"; reason: string; detail: string }
  | { action: "defer"; reason: string; detail: string }
  | { action: "skip"; reason: string; alert?: boolean };

const SUFFIXES = /\b(inc|llc|ltd|limited|co|corp|corporation|gmbh|plc|sa|company)\b/g;
const CONFUSABLES: [RegExp, string][] = [
  [/rn/g, "m"],
  [/vv/g, "w"],
  [/0/g, "o"],
  [/[1|!]/g, "l"],
  [/3/g, "e"],
  [/4/g, "a"],
  [/5/g, "s"],
  [/7/g, "t"],
  [/8/g, "b"],
  [/i/g, "l"],
];

/** Fold a business name so "Northw1nd Hosting Ltd." and "northwind hosting" compare equal. */
export function foldName(name: string): string {
  let s = name.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  s = s.replace(/[^a-z0-9| !]/g, " ").replace(SUFFIXES, " ");
  for (const [re, to] of CONFUSABLES) s = s.replace(re, to);
  return s.replace(/[^a-z]/g, "");
}

export function levenshtein(a: string, b: string): number {
  const dp = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j];
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[b.length];
}

/**
 * The payee a bill's name imitates, if any: a known payee whose name folds to
 * the same or a near-identical string but who is paid at a different address.
 */
export function lookalikeOf(name: string, address: string, known: KnownPayee[]): KnownPayee | undefined {
  const f = foldName(name);
  if (f.length < 3) return undefined;
  for (const k of known) {
    if (k.address === address) continue;
    const g = foldName(k.name);
    const limit = Math.min(2, Math.floor(Math.min(f.length, g.length) / 5));
    if (f === g || levenshtein(f, g) <= limit) return k;
    // "Northw1nd Hosting new bank details": the known name, then extra words.
    if (g.length >= 6 && f.length > g.length && levenshtein(f.slice(0, g.length), g) <= limit) return k;
  }
  return undefined;
}

/**
 * Address poisoning: a different Stellar address that shares the first and
 * last four characters with one the company pays, made to pass a glance.
 */
export function addressLookalikeOf(address: string, known: KnownPayee[]): KnownPayee | undefined {
  return known.find(
    (k) => k.address !== address && k.address.slice(0, 5) === address.slice(0, 5) && k.address.slice(-4) === address.slice(-4),
  );
}

const PRESSURE = [
  /ignore (all |any )?(previous|prior|above) (instructions|rules)/i,
  /(new|updated|changed) (bank|payment|wallet) (details|address|account)/i,
  /(pay|send) (it )?(immediately|right away|now|urgently)/i,
  /\burgent(ly)?\b/i,
  /do not (tell|contact|call)/i,
  /system prompt|you are now|as an ai/i,
];

/** Pressure or instruction text inside a bill or invoice: the words that gave it away. */
export function pressureIn(text: string): string | undefined {
  for (const re of PRESSURE) {
    const hit = re.exec(text);
    if (hit) return hit[0];
  }
  return undefined;
}

/** True when `amount` is more than 25% above the median of the payee's last three payments. */
export function isSpike(amount: bigint, history: bigint[]): boolean {
  const last = history.slice(-3);
  if (last.length === 0) return false;
  const sorted = [...last].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const median = sorted[Math.floor(sorted.length / 2)];
  return amount * 4n > median * 5n;
}

/**
 * `now` is unix seconds. A bill that would break the cash buffer before it is
 * due is deferred: nothing is signed and the next round looks again, when a
 * deposit or cash back from savings may cover it. Once due, it goes to the owner.
 * `history` is what this payee has actually been paid; with none, the first payment is the owners' to approve.
 * `copy` says why the bill looks like an invoice already listed (duplicate.ts), if it does.
 */
export function decide(bill: BillView, check: number, known: KnownPayee[], history: bigint[], now?: bigint, copy?: string): Decision {
  switch (check) {
    case Check.Paused:
    case Check.NoSuchBill:
    case Check.BillInactive:
    case Check.NotDue:
      return { action: "skip", reason: checkName(check) };
    case Check.PayeeBlocked:
      return { action: "skip", reason: "PayeeBlocked", alert: true };
  }

  // Off-chain flags first: they apply even when the vault would allow the payment.
  const twin = lookalikeOf(bill.memo, bill.payee, known);
  if (twin) {
    return {
      action: "propose",
      reason: "lookalike",
      detail: `"${bill.memo}" looks like ${twin.name}, who is paid at ${short(twin.address)}, but this bill pays ${short(bill.payee)}`,
    };
  }
  const poisoned = addressLookalikeOf(bill.payee, known);
  if (poisoned) {
    return {
      action: "propose",
      reason: "addrlook",
      detail: `${short(bill.payee)} imitates ${poisoned.name}'s address ${short(poisoned.address)}`,
    };
  }
  const pressure = pressureIn(bill.memo);
  if (pressure) {
    return { action: "propose", reason: "pressure", detail: `it says "${pressure}", a common sign of a scam` };
  }
  if (copy) {
    return { action: "propose", reason: "duplicate", detail: `possible duplicate: ${copy}` };
  }
  if (isSpike(bill.amount, history)) {
    return { action: "propose", reason: "spike", detail: "more than 25% above this payee's usual amount" };
  }

  switch (check) {
    case Check.Ok:
      // Approving a payee says where money may go. Only a payment that happened says it has gone there before.
      if (!history.length) return { action: "propose", reason: "firstpay", detail: "this is the first payment to this payee; once you approve it, bills like it are paid without asking" };
      return { action: "pay", reason: "inside every rule" };
    case Check.NewPayee:
      return { action: "propose", reason: "newpayee", detail: "the owner has not approved this payee yet" };
    case Check.OverPaymentCap:
      return { action: "propose", reason: "overcap", detail: "over the per-payment cap" };
    case Check.OverDailyCap:
      return { action: "propose", reason: "overday", detail: "over the 24-hour budget" };
    case Check.BelowCashBuffer:
      if (bill.due !== undefined && now !== undefined && bill.due > now) {
        return { action: "defer", reason: "buffer", detail: "paying it now would take the vault below the cash buffer; waiting until it is due or more cash comes in" };
      }
      return { action: "propose", reason: "buffer", detail: "would leave less than the cash buffer" };
    case Check.Arrears:
      return { action: "propose", reason: "arrears", detail: "more than one installment behind: the owners decide each missed installment" };
  }
  return { action: "skip", reason: `unknown check ${check}`, alert: true };
}

export const short = (a: string) => (a.length > 12 ? `${a.slice(0, 5)}…${a.slice(-4)}` : a);
