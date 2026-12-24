import { test } from "node:test";
import assert from "node:assert/strict";
import { checkLabel, dueText, enumIndex, fmt, isFraudSignal, refusal, roleOf, toUnits, paidByAgent, balanceSamples, cursorLedger } from "./model.ts";

test("amounts round-trip and format", () => {
  assert.equal(toUnits("1,240.5"), 12_405_000_000n);
  assert.equal(fmt(12_405_000_000n), "1,240.5");
  assert.equal(fmt(20_000n * 10_000_000n), "20,000");
  assert.throws(() => toUnits("0"));
  assert.throws(() => toUnits("abc"));
  assert.throws(() => toUnits("1.123456789"));
});

test("check codes become owner-facing labels", () => {
  assert.equal(checkLabel(0).tone, "ok");
  assert.equal(checkLabel(6).tone, "owner");
  assert.equal(checkLabel(5).tone, "stop");
  assert.equal(checkLabel(4).text, "Not due yet");
});

test("roles come from the connected address", () => {
  const v = { owner: "O", guardian: "G", agent: "A" };
  assert.equal(roleOf("O", v), "owner");
  assert.equal(roleOf("G", v), "guardian");
  assert.equal(roleOf("X", v), "viewer");
  assert.equal(roleOf(undefined, v), "viewer");
});

test("enums, fraud signals, due dates and refusals", () => {
  assert.equal(enumIndex({ tag: "Open" }, ["Open", "Approved"]), 0);
  assert.equal(enumIndex(2, []), 2);
  assert.ok(isFraudSignal("lookalike"));
  assert.ok(!isFraudSignal("overcap"));
  assert.equal(dueText(1000n, 1000), "due today");
  assert.equal(dueText(BigInt(1000 + 5 * 86400), 1000), "due in 5 days");
  assert.equal(refusal(new Error("HostError: Error(Contract, #5)")), "The vault refused: PayeeBlocked (#5)");
});

test("checkLabel: a buffer-breaking bill is deferred until due, then needs the owner", () => {
  assert.equal(checkLabel(9, 2_000n, 1_000).text, "Deferred: cash buffer");
  assert.equal(checkLabel(9, 1_000n, 1_000).text, "Needs you: would break cash buffer");
  assert.equal(checkLabel(9).text, "Needs you: would break cash buffer");
});

test("paidByAgent: the vault tags payments \"agent\" or \"owner\", not an address", () => {
  assert.equal(paidByAgent(["paid", 1, "agent"]), true);
  assert.equal(paidByAgent(["paid", 2, "owner"]), false);
  assert.equal(paidByAgent(["paid", 3, "GCMXTLVT"]), false);
});

test("balance chart rises on deposits and falls on payments", () => {
  const now = 10_000;
  // Today 150: a deposit of 100 at t=4000, a payment of 50 at t=8000.
  const pts = balanceSamples(150n, [{ at: 8000, delta: -50n }, { at: 4000, delta: 100n }], 10_000, now, 10);
  const at = (t: number) => pts.filter((p) => p.t <= t).at(-1)!.v;
  assert.equal(at(1000), 100n);
  assert.equal(at(5000), 200n);
  assert.equal(at(9000), 150n);
});

test("errors thrown as plain objects read as text", () => {
  assert.equal(refusal({ message: "Request failed with status code 429" }), "Request failed with status code 429");
  assert.equal(refusal({ code: 500, error: { message: "rpc down" } }), "rpc down");
  assert.equal(refusal({ code: -32600 }), '{"code":-32600}');
});

test("an event cursor names its ledger, so reading can stop at the present", () => {
  const at = (ledger: number, pos: number) => `${(BigInt(ledger) << 32n) | BigInt(pos)}-0000000001`;
  assert.equal(cursorLedger(at(1_234_567, 0)), 1_234_567);
  assert.equal(cursorLedger(at(1_234_567, 4_294_967_295)), 1_234_567);
});
