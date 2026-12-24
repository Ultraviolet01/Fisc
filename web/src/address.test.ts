import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import { accountProblem, cleanAddress, grouped } from "./address.ts";

const G = Keypair.random().publicKey();
test("a valid address passes however it was copied", () => {
  for (const s of [G, ` ${G}\n`, `\`${G}\`.`, `"${G}",`, `${G.slice(0, 28)}\n${G.slice(28)}`, `\u200b${G}\u200b`, G.toLowerCase()]) {
    assert.equal(accountProblem(s), null, JSON.stringify(s));
    assert.equal(cleanAddress(s), G);
  }
  assert.equal(grouped(G).replaceAll(" ", ""), G);
});
test("a wrong address says what is wrong", () => {
  assert.match(accountProblem("")!, /starts with G/);
  assert.match(accountProblem(G.slice(0, 51))!, /5 characters short \(51 of 56\)/);
  assert.match(accountProblem(G.slice(0, 55))!, /1 character short/);
  assert.match(accountProblem(G + G)!, /56 characters too many/);
  assert.match(accountProblem(G.slice(0, 20) + "0" + G.slice(21))!, /never contains "0"/);
  assert.match(accountProblem(G.slice(0, 20) + (G[20] === "A" ? "B" : "A") + G.slice(21))!, /fails its own check/);
  assert.match(accountProblem(StrKey.encodeContract(Buffer.alloc(32, 1)))!, /contract or company vault/);
  assert.match(accountProblem(Keypair.random().secret())!, /secret key/);
});
