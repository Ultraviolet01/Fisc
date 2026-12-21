// Keeps Fisc's contract storage alive. Soroban archives an entry whose time to
// live runs out, and the vault only renews an entry when it writes it: a bill due
// in two months, or an approved payee, can go unwritten for longer than that.
// An archived entry has to be restored before any call can read it, so a
// payment, a proposal or the cash reservation would fail until someone did.
//
// This renews them from outside, with Stellar's own ExtendFootprintTTL
// operation, so it works for every contract, the live vaults deployed before
// this existed included. Anyone may extend any entry's lifetime; it needs no
// authority over the contract and changes no data. An entry already archived
// (the job stopped for too long) is restored first with RestoreFootprint, which
// anyone may also do. The agent runs it once a day.
import { Address, BASE_FEE, Keypair, Operation, SorobanDataBuilder, TransactionBuilder, rpc, xdr } from "@stellar/stellar-sdk";

/** Renew an entry once it has fewer than this many ledgers left (about 20 days). */
export const RENEW_BELOW = 345_600;
/** ...to this many ledgers from now (about 31 days), the vault's own TTL_BUMP. */
export const EXTEND_TO = 535_000;
/** Ledger keys per transaction: well inside Soroban's footprint limits. */
const BATCH = 25;

const sym = (s: string) => xdr.ScVal.scvSymbol(s);
const u32 = (n: number) => xdr.ScVal.scvU32(n);
const u64 = (n: bigint | number) => xdr.ScVal.scvU64(BigInt(n));
const addr = (a: string) => new Address(a).toScVal();
/** A `#[contracttype]` enum key: `Bill(3)` is the vector [Bill, 3]. */
export const enumKey = (name: string, ...args: xdr.ScVal[]) => xdr.ScVal.scvVec([sym(name), ...args]);

export function dataKey(contract: string, key: xdr.ScVal, durability = xdr.ContractDataDurability.persistent): xdr.LedgerKey {
  return xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({ contract: new Address(contract).toScAddress(), key, durability }));
}
/** A contract's instance entry (its instance storage lives inside it). */
export const instanceKey = (contract: string) => dataKey(contract, xdr.ScVal.scvLedgerKeyContractInstance());

interface BillLike { id: number; payee: string; next_due: bigint | number; active: boolean }
interface ProposalLike { id: number; bill_id: number; due: bigint | number; status: unknown }

/** Every entry a vault needs to keep working: its instance, bills, their payees and proposals. */
export function vaultKeys(vault: string, bills: BillLike[], proposals: ProposalLike[], extraPayees: string[] = []): xdr.LedgerKey[] {
  const keys = [instanceKey(vault)];
  for (const b of bills) keys.push(dataKey(vault, enumKey("Bill", u32(b.id))));
  const payees = new Set([...bills.filter((b) => b.active).map((b) => b.payee), ...extraPayees]);
  for (const p of payees) keys.push(dataKey(vault, enumKey("Payee", addr(p))));
  for (const p of proposals) {
    keys.push(dataKey(vault, enumKey("Proposal", u32(p.id))));
    keys.push(dataKey(vault, enumKey("Pending", u32(p.bill_id), u64(p.due))));
  }
  return keys;
}

/** The register: its count, every registered vault, their names and their owners' lists. */
export function profileKeys(profile: string, vaults: string[], owners: string[]): xdr.LedgerKey[] {
  const keys = [instanceKey(profile), dataKey(profile, enumKey("Count"))];
  vaults.forEach((v, i) => keys.push(dataKey(profile, enumKey("At", u32(i))), dataKey(profile, enumKey("Name", addr(v)))));
  for (const o of new Set(owners)) keys.push(dataKey(profile, enumKey("Owned", addr(o))));
  return keys;
}

const keyId = (k: xdr.LedgerKey) => k.toXDR("base64");

async function submit(server: rpc.Server, payer: Keypair, passphrase: string, op: xdr.Operation, data: xdr.SorobanTransactionData): Promise<string> {
  let tx = new TransactionBuilder(await server.getAccount(payer.publicKey()), { fee: BASE_FEE, networkPassphrase: passphrase })
    .addOperation(op)
    .setSorobanData(data)
    .setTimeout(120)
    .build();
  tx = await server.prepareTransaction(tx);
  tx.sign(payer);
  const s = await server.sendTransaction(tx);
  if (s.status === "ERROR" || s.status === "TRY_AGAIN_LATER") throw new Error(`${s.hash} ${s.status}`);
  const r = await server.pollTransaction(s.hash, { attempts: 60, sleepStrategy: () => 2_000 });
  if (r.status !== "SUCCESS") throw new Error(`${s.hash} ${r.status}`);
  return s.hash;
}

/** Keys per lookup: testnet RPC refuses larger ones now and then. */
const LOOKUP = 10;
export async function lookup(server: rpc.Server, keys: xdr.LedgerKey[]): Promise<{ entries: rpc.Api.LedgerEntryResult[]; unread: xdr.LedgerKey[] }> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return { entries: (await server.getLedgerEntries(...keys)).entries, unread: [] };
    } catch {
      await new Promise((r) => setTimeout(r, 2_000 * (attempt + 1)));
    }
  }
  // Still refused: one key at a time, so one bad key cannot hide the rest.
  const entries: rpc.Api.LedgerEntryResult[] = [];
  const unread: xdr.LedgerKey[] = [];
  for (const k of keys) {
    try {
      entries.push(...(await server.getLedgerEntries(k)).entries);
    } catch {
      unread.push(k);
    }
  }
  return { entries, unread };
}

/** What one keep-alive run did. `failed` lists entries it could not read or restore: the run is not complete while any remain. */
export type KeepAliveResult = { renewed: number; restored: number; absent: number; checked: number; failed: string[]; hashes: string[] };
type Send = (op: xdr.Operation, data: xdr.SorobanTransactionData) => Promise<string>;

/**
 * Renews every given entry with less than RENEW_BELOW ledgers left, and the
 * contract code behind each instance. An archived entry (the RPC still returns
 * it, with a time to live in the past) is restored first, every one of them,
 * not a capped few. An entry the RPC does not return at all was never created
 * (a payee with no bill, a settled pending marker), so nothing is attempted for
 * it. Entries that could not be read or restored are listed in `failed`.
 */
export async function keepAlive(server: rpc.Server, payer: Keypair, passphrase: string, keys: xdr.LedgerKey[], send?: Send): Promise<KeepAliveResult> {
  const tx: Send = send ?? ((op, data) => submit(server, payer, passphrase, op, data));
  const unique = [...new Map(keys.map((k) => [keyId(k), k])).values()];
  const latest = (await server.getLatestLedger()).sequence;
  const due: xdr.LedgerKey[] = [];
  const archived: xdr.LedgerKey[] = [];
  const failed: string[] = [];
  const found = new Set<string>();
  for (let i = 0; i < unique.length; i += LOOKUP) {
    const { entries, unread } = await lookup(server, unique.slice(i, i + LOOKUP));
    for (const k of unread) failed.push(`${keyId(k)} (unreadable)`);
    for (const k of unread) found.add(keyId(k));
    for (const e of entries) {
      found.add(keyId(e.key));
      const left = (e.liveUntilLedgerSeq ?? 0) - latest;
      if (left < 0) {
        archived.push(e.key);
        continue;
      }
      if (left < RENEW_BELOW) due.push(e.key);
      // An instance names its code; the code entry expires too.
      const data = e.val as unknown as { type: string; contractData?: { val: { type: string; instance?: { executable: { type: string; wasmHash?: unknown } } } } };
      const inst = data.type === "contractData" ? data.contractData!.val : undefined;
      if (inst?.type === "scvContractInstance") {
        const exe = inst.instance!.executable;
        if (exe.type === "contractExecutableWasm") {
          const code = xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: exe.wasmHash as never }));
          const got = await lookup(server, [code]);
          if (got.unread.length) failed.push(`${keyId(code)} (contract code unreadable)`);
          const [c] = got.entries;
          if (c && (c.liveUntilLedgerSeq ?? 0) - latest < 0) archived.push(code);
          else if (c && (c.liveUntilLedgerSeq ?? 0) - latest < RENEW_BELOW && !due.some((k) => keyId(k) === keyId(code))) due.push(code);
        }
      }
    }
  }
  const absent = unique.filter((k) => !found.has(keyId(k))).length;
  const hashes: string[] = [];
  let restored = 0;
  for (const k of archived) {
    try {
      hashes.push(await tx(Operation.restoreFootprint({}), new SorobanDataBuilder().setReadWrite([k]).build()));
      restored++;
      due.push(k); // and give it the full time to live
    } catch (e) {
      failed.push(`${keyId(k)} (restore failed: ${String((e as Error)?.message ?? e).slice(0, 60)})`);
    }
  }
  for (let i = 0; i < due.length; i += BATCH) {
    try {
      hashes.push(await tx(Operation.extendFootprintTtl({ extendTo: EXTEND_TO }), new SorobanDataBuilder().setReadOnly(due.slice(i, i + BATCH)).build()));
    } catch (e) {
      failed.push(`${due.length - i < BATCH ? due.length - i : BATCH} entries (renewal failed: ${String((e as Error)?.message ?? e).slice(0, 60)})`);
    }
  }
  return { renewed: due.length, restored, absent, checked: unique.length, failed, hashes };
}
