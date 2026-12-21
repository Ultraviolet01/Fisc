import { test } from "node:test";
import assert from "node:assert/strict";
import { reviewed, type Reviewer } from "./review.ts";
import type { Decision } from "./guard.ts";

const bill = { id: 1, payee: "G" + "A".repeat(55), amount: 100n, memo: "hosting" };
const says = (verdict: "pay" | "hold"): Reviewer => ({ review: async () => ({ verdict, reason: "because" }) });
const broken: Reviewer = { review: async () => { throw new Error("network down"); } };
const pay: Decision = { action: "pay", reason: "inside every rule" };

test("the review can hold a payment", async () => {
  const d = await reviewed(pay, bill, [], [], says("hold"));
  assert.equal(d.action, "propose");
});

test("the review approving keeps the payment", async () => {
  assert.equal((await reviewed(pay, bill, [], [], says("pay"))).action, "pay");
});

test("the review can never loosen a proposal or a refusal", async () => {
  const prop: Decision = { action: "propose", reason: "newpayee", detail: "x" };
  const skip: Decision = { action: "skip", reason: "PayeeBlocked" };
  assert.deepEqual(await reviewed(prop, bill, [], [], says("pay")), prop);
  assert.deepEqual(await reviewed(skip, bill, [], [], says("pay")), skip);
});

test("a failed review fails closed", async () => {
  const d = await reviewed(pay, bill, [], [], broken);
  assert.equal(d.action, "propose");
  assert.match((d as { detail: string }).detail, /could not run/);
});

test("no reviewer configured leaves the decision unchanged", async () => {
  assert.deepEqual(await reviewed(pay, bill, [], [], undefined), pay);
});

test("Fisc uses only Claude Haiku", async () => {
  const { MODEL } = await import("./model.ts");
  assert.equal(MODEL, "claude-haiku-5-5");
});

test("Claude sees plain USDC amounts, not base units", async () => {
  const { reviewPrompt, usdc } = await import("./review.ts");
  assert.equal(usdc(12_400_000_000n), "1240");
  assert.equal(usdc(5_000_000n), "0.5");
  const p = reviewPrompt({ id: 1, payee: "G", amount: 12_400_000_000n, memo: "x" }, [], [12_400_000_000n]);
  assert.ok(p.includes('"amount_usdc":"1240"') && p.includes('["1240"]') && !p.includes("12400000000"));
});
