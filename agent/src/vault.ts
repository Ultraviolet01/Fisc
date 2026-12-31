// A thin client for the Fisc vault on Stellar, signed with one key.

import { guardAuth } from "./authguard.ts";
import { Keypair, contract, rpc } from "@stellar/stellar-sdk";
import type { AssembledTransaction } from "@stellar/stellar-sdk/contract";
import { multiAuthorizer } from "./multisig.ts";

export const TESTNET = {
  rpcUrl: process.env.STELLAR_RPC_URL ?? "https://soroban-testnet.stellar.org",
  networkPassphrase: process.env.STELLAR_NETWORK_PASSPHRASE ?? "Test SDF Network ; September 2015",
};

export interface Bill {
  id: number;
  payee: string;
  amount: bigint;
  period: bigint;
  next_due: bigint;
  memo: string;
  active: boolean;
}
export interface Proposal {
  id: number;
  bill_id: number;
  payee: string;
  amount: bigint;
  due: bigint;
  reason: string;
  status: { tag: string } | number;
}
/** Spare cash the agent proposed to lend, waiting for the owners. */
export interface InvestProposal { id: number; target: string; amount: bigint; var: bigint; at: bigint; prices_at?: bigint; status: unknown }

/**
 * Until when the owners may approve: 2 hours after the proof's newest price, or,
 * on vaults from before that rule, 24 hours after the proposal.
 */
/** Seconds after the proof's newest price that approval stays open (the vault's MAX_PRICE_AGE_SECS). */
export const PRICE_TTL = 2 * 3600;
export const investDeadline = (p: InvestProposal) => (p.prices_at !== undefined ? Number(p.prices_at) + PRICE_TTL : Number(p.at) + 24 * 3600);

/** The owners' policy for investing: every investment needs a RISC Zero proof against it. */
export interface VaultRisk { prices: string; verifier: string; image_id: Buffer; limit_bps: number; lag: number }
export interface Policy {
  per_payment_cap: bigint;
  daily_cap: bigint;
  cash_buffer: bigint;
}

type Tx<T> = Promise<AssembledTransaction<T>>;
interface VaultMethods {
  pay(a: { bill_id: number }): Tx<null>;
  propose(a: { bill_id: number; reason: string }): Tx<number>;
  check(a: { bill_id: number }): Tx<number | { tag: string }>;
  bills(): Tx<Bill[]>;
  bill(a: { bill_id: number }): Tx<Bill | undefined>;
  proposal(a: { proposal_id: number }): Tx<Proposal | undefined>;
  proposals(): Tx<Proposal[]>;
  policy(): Tx<Policy>;
  balance(): Tx<bigint>;
  spent_today(): Tx<bigint>;
  paused(): Tx<boolean>;
  pause(a: { caller: string }): Tx<null>;
  block_payee(a: { caller: string; payee: string }): Tx<null>;
  reject(a: { caller: string; proposal_id: number }): Tx<null>;
  approve(a: { proposal_id: number }): Tx<null>;
  invest(a: { target: string; amount: bigint }): Tx<null>;
  propose_invest(a: { target: string; amount: bigint; var: bigint; seal: Buffer }): Tx<number>;
  open_investment(): Tx<InvestProposal | undefined>;
  reject_invest(a: { caller: string; id: number }): Tx<null>;
  last_investment(): Tx<InvestProposal | undefined>;
  allowed(a: { target: string }): Tx<boolean>;
  token(): Tx<string>;
  owner(): Tx<string>;
  risk(): Tx<VaultRisk | undefined>;
  recall(a: { caller: string; target: string; amount: bigint }): Tx<null>;
  spare(): Tx<bigint>;
  due_soon(): Tx<bigint>;
  positions(): Tx<[string, bigint][]>;
  agent(): Tx<string>;
  agent_expires(): Tx<bigint>;
  set_target(a: { target: string; allowed: boolean }): Tx<null>;
  set_agent(a: { agent: string; expires: bigint }): Tx<null>;
  unpause(): Tx<null>;
  set_payee(a: { payee: string; status: number }): Tx<null>;
  add_bill(a: { payee: string; amount: bigint; period: bigint; first_due: bigint; memo: string }): Tx<number>;
  withdraw(a: { to: string; amount: bigint }): Tx<null>;
}

/** The contract's error codes, for readable refusals. */
export const VAULT_ERRORS: Record<number, string> = {
  1: "Paused",
  2: "NoSuchBill",
  3: "BillInactive",
  4: "NotDue",
  5: "PayeeBlocked",
  6: "NewPayee",
  7: "OverPaymentCap",
  8: "OverDailyCap",
  9: "BelowCashBuffer",
  10: "NoSuchProposal",
  11: "ProposalClosed",
  12: "ProposalStale",
  13: "AlreadyProposed",
  14: "BadAmount",
  15: "BadPolicy",
  16: "InsufficientFunds",
  17: "NotOwnerOrGuardian",
  18: "AgentExpired",
  19: "TargetNotAllowed",
  20: "OverSpareCash",
  21: "NotOwnerOrAgent",
  22: "NoRiskPolicy",
  23: "TooFewPrices",
  24: "StalePrices",
  25: "OverRiskLimit",
  26: "ProofUsed",
  27: "InvestPending",
  28: "InvestExpired",
  29: "Arrears",
  30: "TooManyBills",
  31: "TooManyProposals",
};

/** "Error(Contract, #5)" anywhere in an error becomes "PayeeBlocked (#5)". */
export function refusal(e: unknown): string {
  // The RPC's own errors are plain objects, { code, message }, not Errors.
  const text = String((e as { message?: unknown } | null)?.message ?? e);
  const m = text.match(/Error\(Contract, #(\d+)\)/);
  if (m) return `${VAULT_ERRORS[Number(m[1])] ?? "Unknown"} (#${m[1]})`;
  if (/Error\(Auth, InvalidAction\)|require_auth|Unauthorized|missing.*signature|needsNonInvokerSigningBy/i.test(text)) return "not authorised: the signatures this needs are missing (an agent key, or too few owner keys)";
  return text.split("\n")[0].slice(0, 200);
}

/** The check enum may come back as a number or as `{ tag }` depending on the spec. */
export function checkCode(v: number | { tag: string }): number {
  if (typeof v === "number") return v;
  const order = ["Ok", "Paused", "NoSuchBill", "BillInactive", "NotDue", "PayeeBlocked", "NewPayee", "OverPaymentCap", "OverDailyCap", "BelowCashBuffer", "Arrears"];
  return order.indexOf(v.tag);
}

/** The hash of the code a contract runs, read from its instance on chain. */
export async function codeHash(contractId: string): Promise<string> {
  const { xdr, Address } = await import("@stellar/stellar-sdk");
  const key = xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({ contract: new Address(contractId).toScAddress(), key: xdr.ScVal.scvLedgerKeyContractInstance(), durability: xdr.ContractDataDurability.persistent }));
  const [e] = (await new PatientServer(TESTNET.rpcUrl, { timeout: 30_000 }).getLedgerEntries(key)).entries;
  if (!e) throw new Error("no such contract");
  const exe = (e.val as any).contractData.val.instance.executable;
  if (!/Wasm/i.test(String(exe.type ?? exe.switch?.().name))) throw new Error("not a Wasm contract");
  return exe.wasmHash.toXDR("hex");
}

/** The server says it is overloaded, not that the call is wrong. */
const busy = (e: unknown) => /queue full|retry later|too many requests|\b(429|502|503|504)\b/i.test(String((e as { message?: unknown })?.message ?? e));

/**
 * An RPC server that waits and asks again when it is busy. Only for simulations and ledger reads,
 * which change nothing. Sending is never repeated: a payment whose answer was lost may have gone
 * through.
 */
export class PatientServer extends rpc.Server {
  waits = [1_000, 3_000, 6_000];
  private async patiently<T>(ask: () => Promise<T>): Promise<T> {
    for (const wait of this.waits) {
      try { return await ask(); }
      catch (e) { if (!busy(e)) throw e; }
      await new Promise((r) => setTimeout(r, wait));
    }
    return ask();
  }
  override simulateTransaction(...args: Parameters<rpc.Server["simulateTransaction"]>) {
    return this.patiently(() => super.simulateTransaction(...args));
  }
  // Every ledger read of the SDK goes through this one: a contract's code and spec, an account.
  override _getLedgerEntries(...keys: Parameters<rpc.Server["_getLedgerEntries"]>) {
    return this.patiently(() => super._getLedgerEntries(...keys));
  }
}

export class Vault {
  private constructor(
    readonly id: string,
    readonly signer: Keypair | undefined,
    private readonly c: contract.Client & VaultMethods,
    private readonly cosigners: Keypair[] = [],
    private readonly actor?: string,
  ) {}

  /**
   * `secret` signs the transaction (and pays its fee). With `cosigners`, the
   * owner's authorization is signed by all of them: for an owner that is a
   * multisig account, pass the keys that meet its threshold, and a `secret`
   * whose own account is not the multisig account.
   */
  static async connect(contractId: string, secret?: string, cosigners: string[] = []): Promise<Vault> {
    const kp = secret ? Keypair.fromSecret(secret) : undefined;
    const signer = kp ? contract.basicNodeSigner(kp, TESTNET.networkPassphrase) : undefined;
    const c = await contract.Client.from<VaultMethods>({
      contractId,
      rpcUrl: TESTNET.rpcUrl,
      networkPassphrase: TESTNET.networkPassphrase,
      publicKey: kp?.publicKey(),
      signTransaction: signer?.signTransaction,
      signAuthEntry: signer?.signAuthEntry,
      server: new PatientServer(TESTNET.rpcUrl, { timeout: 30_000 }),
    });
    // With co-signers the caller is the multisig owner, not the fee payer.
    const actor = cosigners.length ? ((await (c as any).owner()).result as string) : undefined;
    return new Vault(contractId, kp, c as contract.Client & VaultMethods, cosigners.map((s) => Keypair.fromSecret(s)), actor);
  }

  /** Who acts: the signing key, or the multisig owner its co-signers sign for. */
  get address(): string {
    if (this.actor) return this.actor;
    if (!this.signer) throw new Error("this vault client has no signing key");
    return this.signer.publicKey();
  }

  async bill(bill_id: number) { return (await this.c.bill({ bill_id })).result ?? undefined; }
  async proposal(proposal_id: number) { return (await this.c.proposal({ proposal_id })).result ?? undefined; }
  async bills() { return (await this.c.bills()).result; }
  async proposals() { return (await this.c.proposals()).result; }
  async policy() { return (await this.c.policy()).result; }
  async balance() { return (await this.c.balance()).result; }
  async spentToday() { return (await this.c.spent_today()).result; }
  async paused() { return (await this.c.paused()).result; }
  async spare() { return (await this.c.spare()).result; }
  async dueSoon() { return (await this.c.due_soon()).result; }
  async positions() { return (await this.c.positions()).result.map(([target, amount]) => ({ target, amount })); }
  async agent() { return (await this.c.agent()).result; }
  async owner(): Promise<string> { return (await this.c.owner()).result; }
  async agentExpires() { return (await this.c.agent_expires()).result; }
  async check(bill_id: number) { return checkCode((await this.c.check({ bill_id })).result); }

  /** Sign and send; returns the transaction hash. */
  private async send<T>(tx: AssembledTransaction<T>): Promise<{ hash: string; result: T }> {
    if (this.cosigners.length) {
      for (const address of tx.needsNonInvokerSigningBy()) {
        await tx.signAuthEntries({ address, authorizeEntry: multiAuthorizer(this.cosigners) as never });
      }
      // Simulated before anyone signed: simulate again so the fee covers
      // checking every signature against the account's signers.
      await tx.simulate();
    }
    // Sign only what this vault call itself needs: see authguard.ts.
    guardAuth(tx.simulationData.result.auth, this.id);
    const sent = await tx.signAndSend();
    const hash = sent.sendTransactionResponse?.hash ?? sent.getTransactionResponse?.txHash ?? "";
    return { hash, result: sent.result };
  }

  async pay(bill_id: number) { return this.send(await this.c.pay({ bill_id })); }
  async propose(bill_id: number, reason: string) { return this.send(await this.c.propose({ bill_id, reason })); }
  async pause() { return this.send(await this.c.pause({ caller: this.address })); }
  async blockPayee(payee: string) { return this.send(await this.c.block_payee({ caller: this.address, payee })); }
  async rejectInvest(id: number) { return this.send(await this.c.reject_invest({ caller: this.address, id })); }
  async reject(proposal_id: number) { return this.send(await this.c.reject({ caller: this.address, proposal_id })); }

  // Owner-only: these need the owner's key and fail with any other.
  async approve(proposal_id: number) { return this.send(await this.c.approve({ proposal_id })); }
  async unpause() { return this.send(await this.c.unpause()); }
  async setPayee(payee: string, status: "unknown" | "approved" | "blocked") {
    return this.send(await this.c.set_payee({ payee, status: { unknown: 0, approved: 1, blocked: 2 }[status] }));
  }
  async addBill(payee: string, amount: bigint, period: bigint, first_due: bigint, memo: string) {
    return this.send(await this.c.add_bill({ payee, amount, period, first_due, memo }));
  }
  /** Only the first lending vault, made before proof gating (the gate approves, then the agent invests). Current vaults use proposeInvest. */
  async invest(target: string, amount: bigint) {
    return this.send(await this.c.invest({ target, amount }));
  }
  /** Proof-gated vaults: the agent proposes with a proof, and the owners approve. */
  async proposeInvest(target: string, amount: bigint, proof: { var: bigint; seal: Buffer }) {
    const tx = await this.c.propose_invest({ target, amount, var: proof.var, seal: proof.seal });
    const { hash } = await this.send(tx);
    return { hash, id: Number(tx.result) };
  }
  /** Whether the owners allowed this destination; false on vaults from before the view existed. */
  async allowed(target: string): Promise<boolean> {
    return Boolean(await this.c.allowed({ target }).then((t) => t.result).catch(() => false));
  }
  async token(): Promise<string> {
    return (await this.c.token()).result;
  }
  /** The latest investment proposal, whatever became of it. */
  async lastInvestment(): Promise<InvestProposal | undefined> {
    return (await this.c.last_investment()).result ?? undefined;
  }
  /** The investment waiting for the owners, if any. */
  async openInvestment(): Promise<InvestProposal | undefined> {
    return (await this.c.open_investment()).result ?? undefined;
  }
  /** The risk policy, or undefined on a vault without one (or code from before proofs). */
  async risk(): Promise<VaultRisk | undefined> {
    try {
      return (await this.c.risk()).result ?? undefined;
    } catch {
      return undefined;
    }
  }
  async recall(target: string, amount: bigint) { return this.send(await this.c.recall({ caller: this.address, target, amount })); }
  async setTarget(target: string, allowed: boolean) { return this.send(await this.c.set_target({ target, allowed })); }
  async setAgent(agent: string, expires: bigint) { return this.send(await this.c.set_agent({ agent, expires })); }
  async withdraw(to: string, amount: bigint) { return this.send(await this.c.withdraw({ to, amount })); }
}

export const explorer = (hash: string) => `https://stellar.expert/explorer/testnet/tx/${hash}`;
