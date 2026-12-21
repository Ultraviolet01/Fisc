import { test } from "node:test";
import assert from "node:assert/strict";
import { Address, xdr } from "@stellar/stellar-sdk";
import { enumKey, instanceKey, profileKeys, vaultKeys } from "./keepalive.ts";

const V = "CCCOVMOIEBRV6DMGK65SWNK76JUNPXMBAGVQFKBYIB6RDQLNWC3F4LCJ";
const P1 = "GBWZULK43FK4ABWQUK4PRUU2VMIS2H655H24AKA63OB7SPP6IUODKIMD";
const P2 = "GBRATUGKRGMTM6LAJ2KUQIV6XNTIJICC2EQVYFKVKG2GGORCS5CM6RO5";

test("a contracttype key is the variant name and its fields, as the contract stores it", () => {
  const k = enumKey("Bill", xdr.ScVal.scvU32(3));
  assert.equal(k.toXDR("base64"), xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Bill"), xdr.ScVal.scvU32(3)]).toXDR("base64"));
});

test("a vault's keep-alive covers its instance, every bill, active payees and proposals", () => {
  const bills = [
    { id: 1, payee: P1, next_due: 10n, active: true },
    { id: 2, payee: P2, next_due: 20n, active: false },
    { id: 3, payee: P1, next_due: 30n, active: true },
  ];
  const keys = vaultKeys(V, bills, [{ id: 1, bill_id: 1, due: 10n, status: 0 }]);
  // instance + 3 bills + 1 payee (P1 once, P2's bill is closed) + proposal + its pending marker
  assert.equal(keys.length, 1 + 3 + 1 + 2);
  assert.equal(keys[0].toXDR("base64"), instanceKey(V).toXDR("base64"));
});

test("the register's keep-alive covers each vault's slot and name and each owner's list", () => {
  const keys = profileKeys(V, [V, V], [P1, P1]);
  // instance + Count + (At, Name) per vault + Owned once
  assert.equal(keys.length, 2 + 4 + 1);
});

test("keep-alive restores every archived entry, skips ones never created, and reports what failed", async () => {
  const { keepAlive } = await import("./keepalive.ts");
  const LATEST = 1_000;
  // 25 archived bills (more than the old cap of 20), 2 live and short, 1 live and long, 3 never created.
  const archived = Array.from({ length: 25 }, (_, i) => instanceKeyFor(i));
  const short = [instanceKeyFor(100), instanceKeyFor(101)];
  const long = instanceKeyFor(102);
  const never = [instanceKeyFor(200), instanceKeyFor(201), instanceKeyFor(202)];
  const ttl = new Map<string, number>();
  for (const k of archived) ttl.set(k.toXDR("base64"), LATEST - 10);
  for (const k of short) ttl.set(k.toXDR("base64"), LATEST + 100);
  ttl.set(long.toXDR("base64"), LATEST + 10_000_000);
  const server = {
    getLatestLedger: async () => ({ sequence: LATEST }),
    getLedgerEntries: async (...ks: xdr.LedgerKey[]) => ({
      entries: ks.filter((k) => ttl.has(k.toXDR("base64"))).map((k) => ({ key: k, val: { type: "contractData", contractData: { val: { type: "scvU32" } } }, liveUntilLedgerSeq: ttl.get(k.toXDR("base64")) })),
    }),
  } as any;
  const restoredKeys: string[] = [];
  let extended = 0;
  const bad = archived[24].toXDR("base64");
  const send = async (op: xdr.Operation, data: xdr.SorobanTransactionData) => {
    const fp = (data as any).resources.footprint;
    if ((op as any).body.type === "restoreFootprint") {
      const k = fp.readWrite[0].toXDR("base64");
      if (k === bad) throw new Error("tx failed");
      restoredKeys.push(k);
    } else extended += fp.readOnly.length;
    return "h";
  };
  const r = await keepAlive(server, null as any, "test", [...archived, ...short, long, ...never], send);
  assert.equal(r.restored, 24); // all but the one that failed, past the old cap of 20
  assert.equal(r.absent, 3); // never created: nothing attempted
  assert.equal(r.failed.length, 1); // the failed restore is reported, so the run is not marked done
  assert.match(r.failed[0], /restore failed/);
  assert.equal(extended, 24 + 2); // restored entries get the full time to live, as do the short ones
  assert.ok(!restoredKeys.some((k) => never.some((n) => n.toXDR("base64") === k)));
});

function instanceKeyFor(i: number) {
  return xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({ contract: new Address(V).toScAddress(), key: xdr.ScVal.scvU32(i), durability: xdr.ContractDataDurability.persistent }));
}

test("keep-alive reports a contract's code entry it could not read, so the day is not marked done", async () => {
  const { keepAlive } = await import("./keepalive.ts");
  const inst = instanceKeyFor(300);
  const server = {
    getLatestLedger: async () => ({ sequence: 1_000 }),
    getLedgerEntries: async (...ks: xdr.LedgerKey[]) => {
      if (ks.some((k) => (k as any).type === "contractCode" || (k as any).switch?.().name === "contractCode")) throw new Error("could not query captive core");
      return { entries: ks.map((k) => ({ key: k, liveUntilLedgerSeq: 10_000_000, val: { type: "contractData", contractData: { val: { type: "scvContractInstance", instance: { executable: { type: "contractExecutableWasm", wasmHash: Buffer.alloc(32, 7) } } } } } })) };
    },
  } as any;
  const r = await keepAlive(server, null as any, "test", [inst], async () => "h");
  assert.equal(r.failed.length, 1);
  assert.match(r.failed[0], /contract code unreadable/);
});
