import { test } from "node:test";
import assert from "node:assert/strict";
import { parseCommand } from "./telegram.ts";

const G = "G" + "A".repeat(55);

test("guardian commands parse from text and from buttons", () => {
  assert.deepEqual(parseCommand("/pause"), { kind: "pause" });
  assert.deepEqual(parseCommand("/reject 3"), { kind: "reject", proposal: 3 });
  assert.deepEqual(parseCommand("reject:7"), { kind: "reject", proposal: 7 });
  assert.deepEqual(parseCommand("rejectinv:2"), { kind: "rejectinv", proposal: 2 });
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

test("linking a chat needs the code whose hash the owner signed on chain", async () => {
  const { checkLink } = await import("./bot.ts");
  const { createHash } = await import("node:crypto");
  const code = "k3J9xQ2mP0aZ7wLr5TbY1c";
  const onChain = createHash("sha256").update(code).digest("hex");
  assert.equal(checkLink(code, undefined, {}, "1"), "nolink");
  assert.equal(checkLink("someone-elses-guess-1234", onChain, {}, "1"), "wrong");
  assert.equal(checkLink(code, onChain, {}, "1"), "ok");
  // Once chat 1 used it, chat 2 cannot reuse the same code; chat 1 may press Start again.
  assert.equal(checkLink(code, onChain, { hash: onChain, chat: "1" }, "2"), "used");
  assert.equal(checkLink(code, onChain, { hash: onChain, chat: "1" }, "1"), "ok");
});

test("help lines put arguments after the command, not after a colon", async () => {
  const { helpLine } = await import("./commands.ts");
  assert.equal(helpLine(["reject", "<n>: reject a waiting payment"]), "/reject <n>: reject a waiting payment");
  assert.equal(helpLine(["block", "G… reason: block a payee for good"]), "/block G… reason: block a payee for good");
  assert.equal(helpLine(["pause", "stop every agent payment at once"]), "/pause: stop every agent payment at once");
});
