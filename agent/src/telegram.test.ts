import { test } from "node:test";
import assert from "node:assert/strict";
import { parseCommand } from "./telegram.ts";

const G = "G" + "A".repeat(55);

test("guardian commands parse from text and from buttons", () => {
  assert.deepEqual(parseCommand("/pause"), { kind: "pause" });
  assert.deepEqual(parseCommand("/reject 3"), { kind: "reject", proposal: 3 });
  assert.deepEqual(parseCommand("reject:7"), { kind: "reject", proposal: 7 });
  assert.deepEqual(parseCommand(`/block ${G}`), { kind: "block", payee: G, reason: "" });
  assert.deepEqual(parseCommand(`block:${G}`), { kind: "block", payee: G, reason: "" });
  assert.deepEqual(parseCommand("/pause@FiscBot"), { kind: "pause" });
});

test("anything that would loosen the vault is refused by the bot", () => {
  for (const c of ["/unpause", "/withdraw 5", "/unblock " + G]) {
    assert.equal(parseCommand(c).kind, "error", c);
  }
});

test("bad arguments are refused", () => {
  assert.equal(parseCommand("/block notanaddress").kind, "error");
  assert.equal(parseCommand("/reject -1").kind, "error");
  assert.equal(parseCommand("/reject x").kind, "error");
});

test("the new read commands, a block reason, and the Approve button", () => {
  for (const c of ["balance", "pending", "bills", "vaults"]) assert.deepEqual(parseCommand("/" + c), { kind: c });
  assert.deepEqual(parseCommand(`/block ${G} fake invoice from them`), { kind: "block", payee: G, reason: "fake invoice from them" });
  // Approve only explains how the owners approve: the guardian key cannot approve on chain.
  assert.deepEqual(parseCommand("approve:4"), { kind: "approve", proposal: 4 });
  assert.equal(parseCommand("/approve x").kind, "error");
});
