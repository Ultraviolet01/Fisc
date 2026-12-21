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

/** At most this many archived entries are restored in one run. */
const MAX_RESTORES = 20;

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
export async function lookup(server: rpc.Server, keys: xdr.LedgerKey[]): Promise<{ entries: rpc.Api.LedgerEntryResult[] }> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await server.getLedgerEntries(...keys);
    } catch {
      await new Promise((r) => setTimeout(r, 2_000 * (attempt + 1)));
    }
  }
  // Still refused: one key at a time, so one bad key cannot hide the rest.
  const entries: rpc.Api.LedgerEntryResult[] = [];
  for (const k of keys) {
    try {
      entries.push(...(await server.getLedgerEntries(k)).entries);
    } catch (e) {
      console.log(`keep-alive: the RPC would not read one entry (${(e as { message?: string }).message?.slice(0, 80)}); skipped`);
    }
  }
  return { entries };
}

/**
 * Extends every given entry that exists and has less than RENEW_BELOW ledgers
 * left, and the contract code behind each instance. Returns the transaction hashes.
 */
export async function keepAlive(server: rpc.Server, payer: Keypair, passphrase: string, keys: xdr.LedgerKey[]): Promise<{ renewed: number; restored: number; checked: number; hashes: string[] }> {
  const unique = [...new Map(keys.map((k) => [keyId(k), k])).values()];
  const latest = (await server.getLatestLedger()).sequence;
  const due: xdr.LedgerKey[] = [];
  const archived: xdr.LedgerKey[] = [];
  const found = new Set<string>();
  for (let i = 0; i < unique.length; i += LOOKUP) {
    const { entries } = await lookup(server, unique.slice(i, i + LOOKUP));
    for (const e of entries) {
      found.add(keyId(e.key));
      const left = (e.liveUntilLedgerSeq ?? 0) - latest;
      if (left < 0) {
        archived.push(e.key); // past its time to live: restore before it can be extended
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
          const [c] = (await lookup(server, [code])).entries;
          if (c && (c.liveUntilLedgerSeq ?? 0) - latest < RENEW_BELOW && !due.some((k) => keyId(k) === keyId(code))) due.push(code);
        }
      }
    }
  }
  // An entry the RPC did not return may never have existed (a settled bill's
  // pending marker), or may be archived. Ask for a restore one at a time: the
  // simulation refuses one with nothing to restore, and that costs nothing.
  for (const k of unique) if (!found.has(keyId(k))) archived.push(k);
  const hashes: string[] = [];
  let restored = 0;
  for (const k of archived.slice(0, MAX_RESTORES)) {
    try {
      hashes.push(await submit(server, payer, passphrase, Operation.restoreFootprint({}), new SorobanDataBuilder().setReadWrite([k]).build()));
      restored++;
      due.push(k); // and give it the full time to live
    } catch {
      // nothing archived under that key
    }
  }
  for (let i = 0; i < due.length; i += BATCH) {
    hashes.push(await submit(server, payer, passphrase, Operation.extendFootprintTtl({ extendTo: EXTEND_TO }), new SorobanDataBuilder().setReadOnly(due.slice(i, i + BATCH)).build()));
  }
  return { renewed: due.length, restored, checked: unique.length, hashes };
}
