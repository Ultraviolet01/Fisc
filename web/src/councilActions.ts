// What a council member can propose from the dashboard, encoded the way the
// council contract's Action enum expects: [tag, target, function, args].

import { Address, nativeToScVal, xdr } from "@stellar/stellar-sdk";

export type Kind = "approve-bill" | "withdraw" | "approve-payee" | "block-payee" | "unpause" | "renew-agent";

export const KINDS: { kind: Kind; label: string; fields: ("proposal" | "address" | "amount" | "days")[] }[] = [
  { kind: "approve-bill", label: "Approve and pay a bill the agent proposed", fields: ["proposal"] },
  { kind: "withdraw", label: "Withdraw from the vault", fields: ["address", "amount"] },
  { kind: "approve-payee", label: "Approve a payee", fields: ["address"] },
  { kind: "block-payee", label: "Block a payee", fields: ["address"] },
  { kind: "unpause", label: "Unpause the vault", fields: [] },
  { kind: "renew-agent", label: "Renew the agent's key", fields: ["days"] },
];

export interface Params {
  proposal?: number;
  address?: string;
  amount?: bigint; // in 7-decimal units
  days?: number;
}

const call = (vault: string, fn: string, args: xdr.ScVal[]) =>
  xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Call"), new Address(vault).toScVal(), xdr.ScVal.scvSymbol(fn), xdr.ScVal.scvVec(args)]);
const addr = (a: string) => new Address(a).toScVal();

/** The council action and a plain-words memo; throws on missing or bad input. */
export function buildAction(kind: Kind, p: Params, vault: string, agent: string, now = Date.now()): { action: xdr.ScVal; memo: string } {
  const need = <T,>(v: T | undefined, what: string): T => {
    if (v === undefined || v === null || (typeof v === "number" && !Number.isFinite(v))) throw new Error(`${what} is missing`);
    return v;
  };
  switch (kind) {
    case "approve-bill": {
      const id = need(p.proposal, "the proposal");
      return { action: call(vault, "approve", [xdr.ScVal.scvU32(id)]), memo: `Approve and pay the agent's proposal #${id}` };
    }
    case "withdraw": {
      const to = need(p.address, "the address");
      const amount = need(p.amount, "the amount");
      if (amount <= 0n) throw new Error("the amount must be positive");
      return { action: call(vault, "withdraw", [addr(to), nativeToScVal(amount, { type: "i128" })]), memo: `Withdraw ${Number(amount) / 1e7} to ${to.slice(0, 5)}…${to.slice(-4)}` };
    }
    case "approve-payee":
    case "block-payee": {
      const who = need(p.address, "the address");
      const status = kind === "approve-payee" ? 1 : 2;
      return { action: call(vault, "set_payee", [addr(who), xdr.ScVal.scvU32(status)]), memo: `${status === 1 ? "Approve" : "Block"} payee ${who.slice(0, 5)}…${who.slice(-4)}` };
    }
    case "unpause":
      return { action: call(vault, "unpause", []), memo: "Unpause the vault" };
    case "renew-agent": {
      const days = need(p.days, "the number of days");
      if (days <= 0 || days > 365) throw new Error("days must be between 1 and 365");
      const until = BigInt(Math.floor(now / 1000) + days * 86400);
      return { action: call(vault, "set_agent", [addr(agent), nativeToScVal(until, { type: "u64" })]), memo: `Renew the agent's key for ${days} days` };
    }
  }
}

/**
 * Any owner call on the vault as council arguments, so a council member can file
 * it as a proposal. Returns undefined for a method the council does not need.
 */
export function vaultCallArgs(method: string, a: Record<string, unknown>, council: string): xdr.ScVal[] | undefined {
  const i128 = (v: unknown) => nativeToScVal(BigInt(v as bigint), { type: "i128" });
  const u64 = (v: unknown) => nativeToScVal(BigInt(v as bigint), { type: "u64" });
  const u32 = (v: unknown) => xdr.ScVal.scvU32(Number(v));
  const s = (v: unknown) => addr(String(v));
  switch (method) {
    case "set_policy": {
      const p = a.policy as { per_payment_cap: bigint; daily_cap: bigint; cash_buffer: bigint };
      const sym = (k: string) => xdr.ScVal.scvSymbol(k);
      return [
        xdr.ScVal.scvMap([
          new xdr.ScMapEntry({ key: sym("cash_buffer"), val: i128(p.cash_buffer) }),
          new xdr.ScMapEntry({ key: sym("daily_cap"), val: i128(p.daily_cap) }),
          new xdr.ScMapEntry({ key: sym("per_payment_cap"), val: i128(p.per_payment_cap) }),
        ]),
      ];
    }
    case "add_bill":
      return [s(a.payee), i128(a.amount), u64(a.period), u64(a.first_due), xdr.ScVal.scvString(String(a.memo))];
    case "remove_bill":
      return [u32(a.bill_id)];
    case "set_payee":
      return [s(a.payee), u32(a.status)];
    case "approve":
      return [u32(a.proposal_id)];
    case "unpause":
      return [];
    case "withdraw":
      return [s(a.to), i128(a.amount)];
    case "set_target":
      return [s(a.target), xdr.ScVal.scvBool(Boolean(a.allowed))];
    case "set_risk": {
      const r = a.risk as { prices: string; verifier: string; image_id: Uint8Array; limit_bps: number; lag: number };
      const e = (k: string, val: xdr.ScVal) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(k), val });
      return [xdr.ScVal.scvMap([e("image_id", xdr.ScVal.scvBytes(r.image_id as never)), e("lag", u32(r.lag)), e("limit_bps", u32(r.limit_bps)), e("prices", s(r.prices)), e("verifier", s(r.verifier))])];
    }
    case "set_agent":
      return [s(a.agent), u64(a.expires)];
    // These take the caller first: through the council, the council itself.
    case "pause":
      return [addr(council)];
    case "reject":
      return [addr(council), u32(a.proposal_id)];
    case "approve_invest":
      return [u32(a.id)];
    case "reject_invest":
      return [addr(council), u32(a.id)];
    case "block_payee":
      return [addr(council), s(a.payee)];
    case "recall":
      return [addr(council), s(a.target), i128(a.amount)];
    default:
      return undefined;
  }
}

/** The council action that calls `method` on the vault. */
export const vaultCall = (vault: string, method: string, args: xdr.ScVal[]) => call(vault, method, args);
