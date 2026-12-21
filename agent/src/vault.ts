// A thin client for the Fisc vault on Stellar, signed with one key.

import { Keypair, contract, rpc } from "@stellar/stellar-sdk";
import type { AssembledTransaction } from "@stellar/stellar-sdk/contract";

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
  proposals(): Tx<Proposal[]>;
  policy(): Tx<Policy>;
  balance(): Tx<bigint>;
  spent_today(): Tx<bigint>;
  paused(): Tx<boolean>;
  pause(a: { caller: string }): Tx<null>;
  block_payee(a: { caller: string; payee: string }): Tx<null>;
  reject(a: { caller: string; proposal_id: number }): Tx<null>;
  approve(a: { proposal_id: number }): Tx<null>;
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
};

/** "Error(Contract, #5)" anywhere in an error becomes "PayeeBlocked (#5)". */
export function refusal(e: unknown): string {
  const text = e instanceof Error ? e.message : String(e);
  const m = text.match(/Error\(Contract, #(\d+)\)/);
  if (m) return `${VAULT_ERRORS[Number(m[1])] ?? "Unknown"} (#${m[1]})`;
  if (/Error\(Auth, InvalidAction\)|require_auth|Unauthorized|missing.*signature|needsNonInvokerSigningBy/i.test(text)) return "not authorised: the signature this needs is not the agent's";
  return text.split("\n")[0].slice(0, 200);
}

/** The check enum may come back as a number or as `{ tag }` depending on the spec. */
export function checkCode(v: number | { tag: string }): number {
  if (typeof v === "number") return v;
  const order = ["Ok", "Paused", "NoSuchBill", "BillInactive", "NotDue", "PayeeBlocked", "NewPayee", "OverPaymentCap", "OverDailyCap", "BelowCashBuffer"];
  return order.indexOf(v.tag);
}

export class Vault {
  private constructor(
    readonly id: string,
    readonly signer: Keypair | undefined,
    private readonly c: contract.Client & VaultMethods,
  ) {}

  static async connect(contractId: string, secret?: string): Promise<Vault> {
    const kp = secret ? Keypair.fromSecret(secret) : undefined;
    const signer = kp ? contract.basicNodeSigner(kp, TESTNET.networkPassphrase) : undefined;
    const c = await contract.Client.from<VaultMethods>({
      contractId,
      rpcUrl: TESTNET.rpcUrl,
      networkPassphrase: TESTNET.networkPassphrase,
      publicKey: kp?.publicKey(),
      signTransaction: signer?.signTransaction,
      signAuthEntry: signer?.signAuthEntry,
      server: new rpc.Server(TESTNET.rpcUrl, { timeout: 30_000 }),
    });
    return new Vault(contractId, kp, c as contract.Client & VaultMethods);
  }

  get address(): string {
    if (!this.signer) throw new Error("this vault client has no signing key");
    return this.signer.publicKey();
  }

  async bills() { return (await this.c.bills()).result; }
  async proposals() { return (await this.c.proposals()).result; }
  async policy() { return (await this.c.policy()).result; }
  async balance() { return (await this.c.balance()).result; }
  async spentToday() { return (await this.c.spent_today()).result; }
  async paused() { return (await this.c.paused()).result; }
  async check(bill_id: number) { return checkCode((await this.c.check({ bill_id })).result); }

  /** Sign and send; returns the transaction hash. */
  private async send<T>(tx: AssembledTransaction<T>): Promise<{ hash: string; result: T }> {
    const sent = await tx.signAndSend();
    const hash = sent.sendTransactionResponse?.hash ?? sent.getTransactionResponse?.txHash ?? "";
    return { hash, result: sent.result };
  }

  async pay(bill_id: number) { return this.send(await this.c.pay({ bill_id })); }
  async propose(bill_id: number, reason: string) { return this.send(await this.c.propose({ bill_id, reason })); }
  async pause() { return this.send(await this.c.pause({ caller: this.address })); }
  async blockPayee(payee: string) { return this.send(await this.c.block_payee({ caller: this.address, payee })); }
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
  async withdraw(to: string, amount: bigint) { return this.send(await this.c.withdraw({ to, amount })); }
}

export const explorer = (hash: string) => `https://stellar.expert/explorer/testnet/tx/${hash}`;
