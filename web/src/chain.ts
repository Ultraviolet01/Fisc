// Talk to the Fisc vault from the browser. Reads need no wallet; writes are
// signed by Freighter, or on testnet by a demo key kept in memory only.

import { Address, BASE_FEE, Contract, Keypair, TransactionBuilder, contract, nativeToScVal, rpc, xdr } from "@stellar/stellar-sdk";
import * as freighter from "@stellar/freighter-api";

export const NETWORK = {
  rpcUrl: "https://soroban-testnet.stellar.org",
  passphrase: "Test SDF Network ; September 2015",
  explorer: "https://stellar.expert/explorer/testnet",
};
export const txUrl = (hash: string) => `${NETWORK.explorer}/tx/${hash}`;

export interface Signer {
  address: string;
  kind: "freighter" | "demo-key";
  signTransaction: (xdr: string, opts?: { networkPassphrase?: string; address?: string }) => Promise<{ signedTxXdr: string; signerAddress?: string }>;
  signAuthEntry?: contract.ClientOptions["signAuthEntry"];
}

export async function connectFreighter(): Promise<Signer> {
  const conn = await freighter.isConnected();
  if (!conn.isConnected) throw new Error("Freighter is not installed in this browser");
  const access = await freighter.requestAccess();
  if (access.error) throw new Error(access.error.message ?? "Freighter refused access");
  return {
    address: access.address,
    kind: "freighter",
    signTransaction: async (xdr, opts) => {
      const r = await freighter.signTransaction(xdr, { networkPassphrase: NETWORK.passphrase, address: opts?.address ?? access.address });
      if (r.error) throw new Error(r.error.message ?? "Freighter did not sign");
      return { signedTxXdr: r.signedTxXdr, signerAddress: r.signerAddress };
    },
  };
}

/** Testnet only: sign with a secret key held in this tab's memory, never stored. */
export function demoSigner(secret: string): Signer {
  const kp = Keypair.fromSecret(secret.trim());
  const s = contract.basicNodeSigner(kp, NETWORK.passphrase);
  return { address: kp.publicKey(), kind: "demo-key", signTransaction: s.signTransaction, signAuthEntry: s.signAuthEntry };
}

export interface Bill { id: number; payee: string; amount: bigint; period: bigint; next_due: bigint; memo: string; active: boolean }
export interface Proposal { id: number; bill_id: number; payee: string; amount: bigint; due: bigint; reason: string; status: unknown }
export interface Policy { per_payment_cap: bigint; daily_cap: bigint; cash_buffer: bigint }

export interface Snapshot {
  spare: bigint;
  dueSoon: bigint;
  positions: [string, bigint][];
  agentExpires: bigint;
  owner: string;
  agent: string;
  guardian?: string;
  token: string;
  balance: bigint;
  spentToday: bigint;
  paused: boolean;
  policy: Policy;
  bills: Bill[];
  checks: Record<number, number>;
  proposals: Proposal[];
  payees: Record<string, number>;
}

type AnyClient = contract.Client & Record<string, (args?: any) => Promise<contract.AssembledTransaction<any>>>;
const server = new rpc.Server(NETWORK.rpcUrl);

async function client(vault: string, signer?: Signer): Promise<AnyClient> {
  return (await contract.Client.from({
    contractId: vault,
    rpcUrl: NETWORK.rpcUrl,
    networkPassphrase: NETWORK.passphrase,
    publicKey: signer?.address,
    signTransaction: signer?.signTransaction,
    signAuthEntry: signer?.signAuthEntry,
    server,
  })) as AnyClient;
}

const view = async <T,>(c: AnyClient, method: string, args?: object): Promise<T> => (await c[method](args)).result as T;

export async function snapshot(vault: string): Promise<Snapshot> {
  const c = await client(vault);
  const [owner, agent, guardian, token, balance, spentToday, paused, policy, bills, proposals] = await Promise.all([
    view<string>(c, "owner"),
    view<string>(c, "agent"),
    view<string | undefined>(c, "guardian"),
    view<string>(c, "token"),
    view<bigint>(c, "balance"),
    view<bigint>(c, "spent_today"),
    view<boolean>(c, "paused"),
    view<Policy>(c, "policy"),
    view<Bill[]>(c, "bills"),
    view<Proposal[]>(c, "proposals"),
  ]);
  const [spare, dueSoon, positionMap, agentExpires] = await Promise.all([
    view<bigint>(c, "spare"),
    view<bigint>(c, "due_soon"),
    view<[string, bigint][] | Map<string, bigint>>(c, "positions"),
    view<bigint>(c, "agent_expires"),
  ]);
  const positions = positionMap instanceof Map ? [...positionMap.entries()] : (positionMap ?? []);
  const active = bills.filter((b) => b.active);
  const checks: Record<number, number> = {};
  await Promise.all(
    active.map(async (b) => {
      const v = await view<unknown>(c, "check", { bill_id: b.id });
      checks[b.id] = typeof v === "number" ? v : ["Ok", "Paused", "NoSuchBill", "BillInactive", "NotDue", "PayeeBlocked", "NewPayee", "OverPaymentCap", "OverDailyCap", "BelowCashBuffer"].indexOf((v as { tag: string }).tag);
    }),
  );
  const payees: Record<string, number> = {};
  const addrs = [...new Set([...bills.map((b) => b.payee), ...proposals.map((p) => p.payee)])];
  await Promise.all(
    addrs.map(async (a) => {
      const v = await view<unknown>(c, "payee", { payee: a });
      payees[a] = typeof v === "number" ? v : ["Unknown", "Approved", "Blocked"].indexOf((v as { tag: string }).tag);
    }),
  );
  return { spare, dueSoon, positions, agentExpires, owner, agent, guardian, token, balance, spentToday, paused, policy, bills, checks, proposals, payees };
}

/** Sign and send one vault call; returns the transaction hash. */
export async function act(vault: string, signer: Signer, method: string, args?: object): Promise<string> {
  const c = await client(vault, signer);
  const tx = await c[method](args);
  const sent = await tx.signAndSend();
  return sent.sendTransactionResponse?.hash ?? sent.getTransactionResponse?.txHash ?? "";
}

export interface CouncilProposal {
  id: number;
  proposer: string;
  memo: string;
  expires: bigint;
  approvals: string[];
  objections: string[];
  status: unknown;
}
export interface CouncilSnapshot {
  id: string;
  members: string[];
  threshold: number;
  proposals: CouncilProposal[];
}

/** The council that owns the vault: members, threshold and every proposal, newest first. */
export async function councilSnapshot(id: string): Promise<CouncilSnapshot> {
  const c = await client(id);
  const [members, threshold, next] = await Promise.all([view<string[]>(c, "members"), view<number>(c, "threshold"), view<number>(c, "next_id")]);
  const ids = Array.from({ length: next - 1 }, (_, i) => next - 1 - i);
  const proposals = await Promise.all(ids.map((pid) => view<CouncilProposal>(c, "proposal", { id: pid })));
  return { id, members, threshold, proposals };
}

/** Propose an action to the council. Built by hand: the council's action holds raw arguments, which the generated client cannot encode. */
export async function proposeToCouncil(councilId: string, signer: Signer, action: xdr.ScVal, memo: string, ttlDays = 7): Promise<string> {
  const tx = new TransactionBuilder(await server.getAccount(signer.address), { fee: BASE_FEE, networkPassphrase: NETWORK.passphrase })
    .addOperation(
      new Contract(councilId).call(
        "propose",
        new Address(signer.address).toScVal(),
        action,
        xdr.ScVal.scvString(memo),
        nativeToScVal(BigInt(ttlDays * 86400), { type: "u64" }),
      ),
    )
    .setTimeout(120)
    .build();
  const prepared = await server.prepareTransaction(tx); // a refusal (not a member...) surfaces here, before signing
  const { signedTxXdr } = await signer.signTransaction(prepared.toXDR(), { networkPassphrase: NETWORK.passphrase, address: signer.address });
  const sent = await server.sendTransaction(TransactionBuilder.fromXDR(signedTxXdr, NETWORK.passphrase));
  if (sent.status === "ERROR") throw new Error("the network refused the transaction");
  const done = await server.pollTransaction(sent.hash, { attempts: 60 });
  if (done.status !== "SUCCESS") throw new Error(`transaction ${done.status}`);
  return sent.hash;
}
