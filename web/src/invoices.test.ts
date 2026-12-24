import { StrKey } from "@stellar/stellar-sdk";
import { test } from "node:test";
import assert from "node:assert/strict";
import { duplicate, inVault, eachOf, newRow, toBill, type Row } from "./invoices";

const G = StrKey.encodeEd25519PublicKey(new Uint8Array(32).fill(1)), H = StrKey.encodeEd25519PublicKey(new Uint8Array(32).fill(2));
const row = (name: string, payee: string, memo: string, state: Row["state"] = "ready"): Row => ({ ...newRow({ name } as File), state, draft: { payee, memo, amount: "1", due: "2027-01-05" } });

test("ten files are read a few at a time, each exactly once", async () => {
  let now = 0, most = 0;
  const seen: number[] = [];
  await eachOf([...Array(10).keys()], 3, async (n) => {
    most = Math.max(most, ++now);
    await new Promise((r) => setTimeout(r, n % 3));
    seen.push(n);
    now--;
  });
  assert.equal(most, 3);
  assert.deepEqual(seen.sort((a, b) => a - b), [...Array(10).keys()]);
});

test("the same invoice twice is caught within the batch and against the vault", () => {
  const rows = [row("a.pdf", G, "Northwind NW-1"), row("b.pdf", G, "northwind nw-1 "), row("c.pdf", G, "Northwind NW-2"), row("d.pdf", H, "Northwind NW-1")];
  rows[2].draft.amount = "2";
  assert.equal(duplicate(rows, 0, []), null);
  assert.match(duplicate(rows, 1, [])!, /^a\.pdf has the same invoice number$/);
  assert.equal(duplicate(rows, 2, []), null);
  assert.match(duplicate(rows, 3, [])!, /a\.pdf has .* to a different account/); // new bank details, same invoice
  assert.match(duplicate(rows, 2, [{ payee: G, memo: "NORTHWIND NW-2" }])!, /already in your vault/);
  rows[2].draft.amount = "1"; // renumbered, all else the same
  assert.match(duplicate(rows, 2, [])!, /same payee and amount/);
  // A bill just added from this batch is in the vault too: that is not a duplicate of itself.
  assert.equal(duplicate([row("a.pdf", G, "x", "added")], 0, [{ payee: G, memo: "x" }]), null);
  // A held copy never becomes a bill, so it does not block the good one.
  assert.equal(duplicate([row("a.pdf", G, "x", "held"), row("b.pdf", G, "x")], 1, []), null);
});

test("a copy already in the vault is caught whatever was edited, and a half-typed bill is not", () => {
  const bills = [{ payee: G, memo: "Northwind Hosting NW-1042", amount: 12_405_000_000n, next_due: BigInt(Date.parse("2027-01-05") / 1000) }];
  const d = { payee: G, amount: "1,240.50", memo: "Northwind Hosting NW-1042", due: "2027-01-05" };
  for (const edit of [{}, { memo: "northwind hosting nw 1O42" }, { amount: "1,240.51" }, { due: "2027-04-01" }, { payee: H }, { memo: "Northwind Hosting NW-1043" }]) assert.match(inVault({ ...d, ...edit }, bills)!, /already in your vault/, JSON.stringify(edit));
  assert.equal(inVault({ ...d, memo: "Northwind Hosting NW-1043", amount: "900", due: "2027-02-05" }, bills), null);
  assert.equal(inVault({ payee: G, memo: "", amount: "", due: "" }, bills), null);
  assert.equal(inVault({ payee: G, memo: "Hosting", amount: "", due: "" }, bills), null);
});

test("a draft becomes a one-time bill only when every field is right", () => {
  const good = { payee: G, amount: "1,240.50", memo: " Northwind NW-1 ", due: "2027-01-05" };
  const b = toBill(good);
  assert.deepEqual([b.amount, b.period, b.memo], [12_405_000_000n, 0n, "Northwind NW-1"]);
  for (const [bad, why] of [[{ memo: "" }, /name/], [{ payee: "GABC" }, /4 of 56/], [{ amount: "0" }, /zero/], [{ amount: "ten" }, /amount/], [{ due: "" }, /due date/], [{ due: "2027-13-40" }, /due date/]] as const)
    assert.throws(() => toBill({ ...good, ...bad }), why);
});
