// Talk to the Fisc vault from the browser. Reads need no wallet; writes are
// signed by Freighter, or on testnet by a demo key kept in memory only.

import { unlisted } from "../../agent/src/duplicate.ts";
import { Address, BASE_FEE, Contract, Keypair, Operation, TransactionBuilder, contract, nativeToScVal, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import * as freighter from "@stellar/freighter-api";
import { Buffer } from "buffer";
import { payeesIn, type HorizonOp } from "./payees";
import { BLEND_USDC, LEND_TARGET, type LendingSetup } from "./savings";
import { cursorLedger } from "./model";
import { connectWallet } from "./wallet";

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
  return { kind: "freighter", ...(await connectWallet(freighter, NETWORK.passphrase)) };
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
  /** A savings company only: which of the owner's two lending permissions are given. */
  lending?: LendingSetup;
  /** Spare cash the agent proposed to lend, with its risk proof checked; waits for the owners. */
  investment?: InvestProposal;
}

export interface InvestProposal { id: number; target: string; amount: bigint; var: bigint; at: bigint; prices_at?: bigint; status: unknown }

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

/** Closed bills older than the vault's own list (it returns the 50 newest), for the duplicate check. */
export async function olderBills(vault: string, listed: Bill[]): Promise<Bill[]> {
  const c = await client(vault);
  return unlisted(listed, (id) => view<Bill | undefined>(c, "bill", { bill_id: id }));
}

export async function snapshot(vault: string, alsoPayees: string[] = []): Promise<Snapshot> {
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
  // Vaults from before proof gating have no investment proposals.
  const investment = await view<InvestProposal | undefined>(c, "open_investment").catch(() => undefined);
  const positions = positionMap instanceof Map ? [...positionMap.entries()] : (positionMap ?? []);
  const active = bills.filter((b) => b.active);
  const checks: Record<number, number> = {};
  await Promise.all(
    active.map(async (b) => {
      const v = await view<unknown>(c, "check", { bill_id: b.id });
      checks[b.id] = typeof v === "number" ? v : ["Ok", "Paused", "NoSuchBill", "BillInactive", "NotDue", "PayeeBlocked", "NewPayee", "OverPaymentCap", "OverDailyCap", "BelowCashBuffer", "Arrears"].indexOf((v as { tag: string }).tag);
    }),
  );
  const payees: Record<string, number> = {};
  const addrs = [...new Set([...bills.map((b) => b.payee), ...proposals.map((p) => p.payee), ...alsoPayees])];
  await Promise.all(
    addrs.map(async (a) => {
      const v = await view<unknown>(c, "payee", { payee: a });
      payees[a] = typeof v === "number" ? v : ["Unknown", "Approved", "Blocked"].indexOf((v as { tag: string }).tag);
    }),
  );
  let lending: LendingSetup | undefined;
  if (token === BLEND_USDC) {
    const [risk, allowed] = await Promise.all([view<{ limit_bps: number } | undefined>(c, "risk").catch(() => undefined), view<boolean>(c, "allowed", { target: LEND_TARGET }).catch(() => false)]);
    lending = { risk: !!risk, allowed, limitBps: risk ? Number(risk.limit_bps) : undefined };
  }
  return { lending, spare, dueSoon, positions, agentExpires, owner, agent, guardian, token, balance, spentToday, paused, policy, bills, checks, proposals, payees, investment };
}

/** Payees the owner set on this vault, from the owner's own transactions: the network's events go back only about 7 days. */
export async function payeesSetBy(owner: string, vault: string): Promise<string[]> {
  if (!owner.startsWith("G")) return [];
  const ops: HorizonOp[] = [];
  let url: string | undefined = `https://horizon-testnet.stellar.org/accounts/${owner}/operations?order=desc&limit=200`;
  for (let page = 0; page < 5 && url; page++) {
    const r = await fetch(url);
    if (!r.ok) break;
    const body = (await r.json()) as { _embedded: { records: HorizonOp[] }; _links: { next?: { href: string } } };
    ops.push(...body._embedded.records);
    url = body._embedded.records.length === 200 ? body._links.next?.href : undefined;
  }
  return payeesIn(ops, vault, (v) => scValToNative(xdr.ScVal.fromXDR(v, "base64")));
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

/** Sign and send one operation from the signer's account; returns the hash and the result. */
async function sendOp(signer: Signer, op: xdr.Operation): Promise<{ hash: string; result?: xdr.ScVal }> {
  const tx = new TransactionBuilder(await server.getAccount(signer.address), { fee: BASE_FEE, networkPassphrase: NETWORK.passphrase })
    .addOperation(op)
    .setTimeout(120)
    .build();
  const prepared = await server.prepareTransaction(tx); // a refusal surfaces here, before signing
  const { signedTxXdr } = await signer.signTransaction(prepared.toXDR(), { networkPassphrase: NETWORK.passphrase, address: signer.address });
  const sent = await server.sendTransaction(TransactionBuilder.fromXDR(signedTxXdr, NETWORK.passphrase));
  if (sent.status === "ERROR") throw new Error("the network refused the transaction");
  const done = await server.pollTransaction(sent.hash, { attempts: 60 });
  if (done.status !== "SUCCESS") throw new Error(`transaction ${done.status}`);
  return { hash: sent.hash, result: (done as rpc.Api.GetSuccessfulTransactionResponse).returnValue };
}

export interface NewVault {
  wasmHash: string;
  owner: string;
  agent: string;
  agentDays: number;
  token: string;
  policy: Policy;
}

/** Create a Fisc vault from the vault code already on testnet; returns its contract id and the transaction. */
export async function createVault(signer: Signer, v: NewVault): Promise<{ vault: string; hash: string }> {
  const i128 = (n: bigint) => nativeToScVal(n, { type: "i128" });
  const sym = (k: string) => xdr.ScVal.scvSymbol(k);
  // A contract struct is a map with its field names sorted.
  const policy = xdr.ScVal.scvMap([
    new xdr.ScMapEntry({ key: sym("cash_buffer"), val: i128(v.policy.cash_buffer) }),
    new xdr.ScMapEntry({ key: sym("daily_cap"), val: i128(v.policy.daily_cap) }),
    new xdr.ScMapEntry({ key: sym("per_payment_cap"), val: i128(v.policy.per_payment_cap) }),
  ]);
  const expires = BigInt(Math.floor(Date.now() / 1000) + v.agentDays * 86400);
  const { hash, result } = await sendOp(
    signer,
    Operation.createCustomContract({
      address: new Address(signer.address),
      wasmHash: Buffer.from(v.wasmHash, "hex"),
      salt: Buffer.from(crypto.getRandomValues(new Uint8Array(32))),
      constructorArgs: [
        new Address(v.owner).toScVal(),
        new Address(v.agent).toScVal(),
        nativeToScVal(expires, { type: "u64" }),
        xdr.ScVal.scvVoid(), // no guardian yet
        new Address(v.token).toScVal(),
        policy,
      ],
    }),
  );
  if (!result) throw new Error("the network did not return the new vault's address");
  return { vault: Address.fromScVal(result).toString(), hash };
}

/** Move the vault's token from the signer's account into the vault. */
export async function deposit(signer: Signer, token: string, vault: string, amount: bigint): Promise<string> {
  const op = new Contract(token).call("transfer", new Address(signer.address).toScVal(), new Address(vault).toScVal(), nativeToScVal(amount, { type: "i128" }));
  return (await sendOp(signer, op)).hash;
}

/** The signer's balance of a token, in base units; 0 when they hold none. */
export async function tokenBalance(token: string, who: string): Promise<bigint> {
  try {
    const c = await client(token);
    return BigInt((await c.balance({ id: who })).result as bigint);
  } catch {
    return 0n;
  }
}

export interface VaultEvent {
  kind: string;
  at: number; // ms
  tx: string;
  topic: unknown[];
  value: unknown;
}

/**
 * Every matching event from `start` to `latest`. Each call scans a few thousand ledgers and always
 * returns a cursor, even at the end, so stop once the cursor has reached `latest`.
 */
async function eventsUpTo(filters: rpc.Api.EventFilter[], start: number, latest: number): Promise<rpc.Api.EventResponse[]> {
  let r = await server.getEvents({ startLedger: start, filters, limit: 200 });
  const out = [...r.events];
  for (let i = 0; i < 100 && r.cursor && cursorLedger(r.cursor) < latest; i++) {
    r = await server.getEvents({ cursor: r.cursor, filters, limit: 200 });
    out.push(...r.events);
  }
  return out;
}

/** Everything the vault announced on chain since `startLedger`, oldest first. The network keeps about 7 days. */
export async function history(vault: string, startLedger?: number): Promise<VaultEvent[]> {
  const latest = (await server.getLatestLedger()).sequence;
  const floor = latest - 120_000;
  const filters = [{ type: "contract" as const, contractIds: [vault] }];
  const out = await eventsUpTo(filters, Math.max(floor, startLedger ?? floor), latest);
  return out.map((e) => {
    const topic = e.topic.map((t) => scValToNative(t));
    return { kind: String(topic[0]), at: Date.parse(e.ledgerClosedAt), tx: e.txHash, topic, value: scValToNative(e.value) };
  });
}

/** Propose an action to the council. Built by hand: the council's action holds raw arguments, which the generated client cannot encode. */
export async function proposeToCouncil(councilId: string, signer: Signer, action: xdr.ScVal, memo: string, ttlDays = 7): Promise<string> {
  const op = new Contract(councilId).call(
    "propose",
    new Address(signer.address).toScVal(),
    action,
    xdr.ScVal.scvString(memo),
    nativeToScVal(BigInt(ttlDays * 86400), { type: "u64" }),
  );
  return (await sendOp(signer, op)).hash;
}

/**
 * Every token movement into or out of the vault over the network's event window
 * (about 7 days), newest first: `delta` is positive for money in, negative for money out.
 * `peer` is the other side and `tx` the transaction, so a caller can leave out moves to and from savings.
 */
export async function cashFlows(token: string, vault: string): Promise<{ at: number; delta: bigint; peer: string; tx: string }[]> {
  const latest = (await server.getLatestLedger()).sequence;
  const start = Math.max(1, latest - 120_000);
  const v = new Address(vault).toScVal().toXDR("base64");
  const sym = (s: string) => xdr.ScVal.scvSymbol(s).toXDR("base64");
  const filters = [
    { type: "contract" as const, contractIds: [token], topics: [[sym("transfer"), v, "*", "**"], [sym("transfer"), "*", v, "**"], [sym("mint"), v, "**"], [sym("burn"), v, "**"], [sym("clawback"), v, "**"]] },
  ];
  const all = await eventsUpTo(filters, start, latest);
  const out: { at: number; delta: bigint; peer: string; tx: string }[] = [];
  for (const e of all) {
    const t = e.topic.map((x) => scValToNative(x));
    const raw = scValToNative(e.value) as unknown;
    const amount = BigInt(typeof raw === "object" && raw !== null && "amount" in raw ? (raw as { amount: bigint }).amount : (raw as bigint));
    const kind = String(t[0]);
    let delta = 0n, peer = "";
    if (kind === "transfer") {
      const [from, to] = [String(t[1]), String(t[2])];
      if (from === to) continue;
      delta = to === vault ? amount : -amount;
      peer = to === vault ? from : to;
    } else if (kind === "mint") delta = amount;
    else delta = -amount;
    out.push({ at: Date.parse(e.ledgerClosedAt), delta, peer, tx: e.txHash });
  }
  return out.sort((a, b) => b.at - a.at);
}

/** The Telegram link the vault's owner signed (contracts/alert-link), or null. */
export async function alertLinkOf(linkContract: string, vault: string): Promise<{ code_hash: Uint8Array; at: bigint; by: string } | null> {
  return (await view<{ code_hash: Uint8Array; at: bigint; by: string } | undefined>(await client(linkContract), "get", { vault })) ?? null;
}

/** The company name the owners signed into contracts/profile, or null. */
/** The one token a vault holds. */
export const vaultToken = async (vault: string) => view<string>(await client(vault), "token");

export async function companyNameOf(profile: string | undefined, vault: string): Promise<string | null> {
  if (!profile) return null;
  return (await view<string | undefined>(await client(profile), "name", { vault }).catch(() => undefined)) ?? null;
}

/** The founder's companies from the on-chain register, with their names: the same on any device. */
export async function companiesOf(profile: string | undefined, owner: string): Promise<{ vault: string; name: string }[]> {
  if (!profile) return [];
  const c = await client(profile);
  const vaults = (await view<string[] | undefined>(c, "vaults_of", { owner }).catch(() => undefined)) ?? [];
  return Promise.all(vaults.map(async (vault) => ({ vault, name: (await view<string | undefined>(c, "name", { vault }).catch(() => undefined)) ?? `Vault ${vault.slice(0, 5)}…` })));
}
