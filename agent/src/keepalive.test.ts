import { test } from "node:test";
import assert from "node:assert/strict";
import { xdr } from "@stellar/stellar-sdk";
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
