// What the agent's signature may authorise, checked before it signs.
//
// The agent signs as the transaction's source account, and that signature
// covers every authorisation the simulation recorded. A contract the agent
// calls could ask for more than the call itself: a "vault" that, inside
// pay(), moves the agent's own XLM, or a price recorder, verifier or savings
// target an owner pointed their vault at that does the same. On a genuine
// Fisc vault, an agent call authorises exactly one thing: that vault's own
// function, with nothing nested under it (token moves come from the vault's
// authority; the verifier, the price recorder and Blend's adapter need none
// of the agent's). So anything else is refused before a signature exists.
import { Address, xdr } from "@stellar/stellar-sdk";

const get = (o: any, k: string) => (typeof o?.[k] === "function" ? o[k]() : o?.[k]);
const tag = (o: any): string => String(o?.type ?? o?.switch?.()?.name ?? "");

/** The contract and function an authorised invocation names, or undefined for anything else (e.g. creating a contract). */
function call(inv: any): { contract: string; fn: string } | undefined {
  const f = get(inv, "function");
  if (!/contractFn/i.test(tag(f))) return undefined;
  const c = get(f, "contractFn");
  const addr = get(c, "contractAddress");
  const name = get(c, "functionName");
  return { contract: Address.fromScAddress(addr).toString(), fn: Buffer.isBuffer(name) ? name.toString() : String(name) };
}

/**
 * Throws unless every authorisation in `entries` is a call to `contract`
 * with no nested authorisation. `allowed` limits which functions, if given.
 */
export function guardAuth(entries: xdr.SorobanAuthorizationEntry[] | undefined, contract: string, allowed?: string[]): void {
  for (const e of entries ?? []) {
    const root = get(e, "rootInvocation");
    const c = call(root);
    if (!c) throw new Error(`refused to sign: the transaction asks to authorise something other than a contract call`);
    if (c.contract !== contract) throw new Error(`refused to sign: it would authorise a call to ${c.contract}, not to ${contract}`);
    if (allowed && !allowed.includes(c.fn)) throw new Error(`refused to sign: it would authorise ${c.fn}, which the agent never calls`);
    const subs = get(root, "subInvocations") ?? [];
    if (subs.length) throw new Error(`refused to sign: ${c.contract}.${c.fn} asks the agent to authorise ${subs.length} further call(s) inside it`);
  }
}
