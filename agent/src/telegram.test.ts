import { test } from "node:test";
import assert from "node:assert/strict";
import { parseCommand } from "./telegram.ts";

const G = "G" + "A".repeat(55);

test("guardian commands parse from text and from buttons", () => {
  assert.deepEqual(parseCommand("/pause"), { kind: "pause" });
  assert.deepEqual(parseCommand("/reject 3"), { kind: "reject", proposal: 3 });
  assert.deepEqual(parseCommand("reject:7"), { kind: "reject", proposal: 7 });
  assert.deepEqual(parseCommand(`/block ${G}`), { kind: "block", payee: G });
  assert.deepEqual(parseCommand(`block:${G}`), { kind: "block", payee: G });
  assert.deepEqual(parseCommand("/pause@CofferBot"), { kind: "pause" });
});

test("anything that would loosen the vault is refused by the bot", () => {
  for (const c of ["/unpause", "/approve 1", "/withdraw 5", "/unblock " + G]) {
    assert.equal(parseCommand(c).kind, "error", c);
  }
});

test("bad arguments are refused", () => {
  assert.equal(parseCommand("/block notanaddress").kind, "error");
  assert.equal(parseCommand("/reject -1").kind, "error");
  assert.equal(parseCommand("/reject x").kind, "error");
});
