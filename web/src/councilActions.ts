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
