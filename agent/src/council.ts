// Talk to a Fisc council: propose, approve, object, execute. Each member signs
// their own vote as the transaction's source, so every vote is a transaction.

import { Address, BASE_FEE, authorizeEntry, Contract, Keypair, TransactionBuilder, nativeToScVal, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import { TESTNET } from "./vault.ts";

const server = new rpc.Server(TESTNET.rpcUrl, { timeout: 60_000 });

export type Action =
  | { call: { target: string; fn: string; args: xdr.ScVal[] } }
  | { addMember: string }
  | { removeMember: string }
  | { setThreshold: number };

/** The contract's Action enum as Soroban encodes it: a vector of tag then values. */
export function actionScVal(a: Action): xdr.ScVal {
  const sym = (s: string) => xdr.ScVal.scvSymbol(s);
  if ("call" in a) return xdr.ScVal.scvVec([sym("Call"), new Address(a.call.target).toScVal(), sym(a.call.fn), xdr.ScVal.scvVec(a.call.args)]);
  if ("addMember" in a) return xdr.ScVal.scvVec([sym("AddMember"), new Address(a.addMember).toScVal()]);
  if ("removeMember" in a) return xdr.ScVal.scvVec([sym("RemoveMember"), new Address(a.removeMember).toScVal()]);
  return xdr.ScVal.scvVec([sym("SetThreshold"), xdr.ScVal.scvU32(a.setThreshold)]);
}

/**
 * Build, simulate, sign and send one call. With `nested`, the source may also
 * have to sign inside the call (the buyer accepting a vault in set_owner):
 * simulate allowing that, then sign the source's authorization entries.
 */
export async function invoke(source: Keypair, contractId: string, fn: string, args: xdr.ScVal[], nested = false) {
  const tx = new TransactionBuilder(await server.getAccount(source.publicKey()), { fee: BASE_FEE, networkPassphrase: TESTNET.networkPassphrase })
    .addOperation(new Contract(contractId).call(fn, ...args))
    .setTimeout(120)
    .build();
  let prepared;
  if (!nested) {
    prepared = await server.prepareTransaction(tx); // throws with the contract's error if it would fail
  } else {
    const sim = await server.simulateTransaction(tx, undefined, "record_allow_nonroot" as never);
    if (rpc.Api.isSimulationError(sim)) throw new Error(sim.error);
    const until = (await server.getLatestLedger()).sequence + 100;
    const auth = await Promise.all(
      (sim.result?.auth ?? []).map((e) =>
        (e.credentials as unknown as { type: string }).type === "sorobanCredentialsAddress"
          ? authorizeEntry(e, source, until, TESTNET.networkPassphrase)
          : e,
      ),
    );
    const signedSim = { ...sim, result: { ...sim.result!, auth } };
    prepared = rpc.assembleTransaction(tx, signedSim as never).build();
    // simulate again with the signatures in place so the fee covers checking them
    const again = await server.simulateTransaction(prepared);
    if (rpc.Api.isSimulationError(again)) throw new Error(again.error);
    prepared = rpc.assembleTransaction(prepared, again).build();
  }
  prepared.sign(source);
  const sent = await server.sendTransaction(prepared);
  if (sent.status === "ERROR") throw new Error(`send failed ${sent.hash}`);
  const done = await server.pollTransaction(sent.hash, { attempts: 60 });
  if (done.status !== "SUCCESS") throw new Error(`transaction ${sent.hash} ${done.status}`);
  const rv = (done as rpc.Api.GetSuccessfulTransactionResponse).returnValue;
  return { hash: sent.hash, result: rv ? scValToNative(rv) : undefined };
}

export const COUNCIL_ERRORS: Record<number, string> = {
  1: "NotMember", 2: "NoSuchProposal", 3: "NotOpen", 4: "Expired", 5: "NotEnoughApprovals",
  6: "BadThreshold", 7: "AlreadyMember", 8: "TooManyMembers", 9: "BadTtl",
};

export class Council {
  constructor(readonly id: string) {}
  propose(member: Keypair, action: Action, memo: string, ttlSecs = 7 * 86400) {
    return invoke(member, this.id, "propose", [
      new Address(member.publicKey()).toScVal(), actionScVal(action), xdr.ScVal.scvString(memo), nativeToScVal(BigInt(ttlSecs), { type: "u64" }),
    ]);
  }
  approve(member: Keypair, id: number) {
    return invoke(member, this.id, "approve", [new Address(member.publicKey()).toScVal(), xdr.ScVal.scvU32(id)]);
  }
  object(member: Keypair, id: number) {
    return invoke(member, this.id, "object", [new Address(member.publicKey()).toScVal(), xdr.ScVal.scvU32(id)]);
  }
  /** Anyone may run an approved proposal; `caller` only pays the fee (and signs, if the action asks it to). */
  execute(caller: Keypair, id: number, callerSignsInside = false) {
    return invoke(caller, this.id, "execute", [xdr.ScVal.scvU32(id)], callerSignsInside);
  }
}
