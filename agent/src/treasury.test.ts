import { test } from "node:test";
import assert from "node:assert/strict";
import { planTreasury } from "./treasury.ts";

const T = "CSAVINGS";
const base = { balance: 10_000n, buffer: 2_000n, dueSoon: 1_500n, spare: 6_500n, positions: [] };

test("spare cash above the minimum is invested", () => {
  assert.deepEqual(planTreasury(base, T, 1_000n), { kind: "invest", target: T, amount: 6_500n });
});

test("small spare amounts stay put", () => {
  assert.equal(planTreasury({ ...base, spare: 500n }, T, 1_000n).kind, "none");
});

test("a shortfall for upcoming bills recalls just what is needed", () => {
  const v = { balance: 2_500n, buffer: 2_000n, dueSoon: 1_500n, spare: 0n, positions: [{ target: T, amount: 8_000n }] };
  assert.deepEqual(planTreasury(v, T, 1_000n), { kind: "recall", target: T, amount: 1_000n });
});

test("a recall never asks for more than is invested", () => {
  const v = { balance: 0n, buffer: 2_000n, dueSoon: 1_500n, spare: 0n, positions: [{ target: T, amount: 700n }] };
  assert.deepEqual(planTreasury(v, T, 1_000n), { kind: "recall", target: T, amount: 700n });
});

test("no target, nothing invested", () => {
  assert.equal(planTreasury(base, undefined, 1n).kind, "none");
});
