import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { valueAtRisk, windowHash, withinLimit, type Point } from "./risk.ts";

const ONE = 100_000_000_000_000n;
const series = (f: (i: number) => bigint): Point[] => Array.from({ length: 48 }, (_, i) => ({ ts: BigInt(1000 + i * 300), price: f(i) }));

test("a steady price has no value at risk", () => {
  assert.equal(valueAtRisk(series(() => ONE), 1_000_0000000n, 12), 0n);
});

test("a falling price shows the loss and breaks a tight limit", () => {
  const p = series((i) => (ONE * BigInt(400 - i)) / 400n);
  const v = valueAtRisk(p, 1_000_0000000n, 12);
  assert.ok(v > 30_0000000n && v < 40_0000000n, String(v));
  assert.equal(withinLimit(v, 1_000_0000000n, 100), false);
  assert.equal(withinLimit(v, 1_000_0000000n, 500), true);
});

test("too short a history is refused", () => {
  assert.throws(() => valueAtRisk(series(() => ONE).slice(0, 25), 1n, 12));
});

test("the window hash matches the contract's encoding", () => {
  const raw = Buffer.alloc(24);
  raw[7] = 1;
  raw[23] = 2;
  assert.equal(windowHash([{ ts: 1n, price: 2n }]).toString("hex"), createHash("sha256").update(raw).digest("hex"));
});

test("the same input gives the VaR the prover computed", () => {
  // From prover/core with a ±0.03% sine wiggle: var 165735 on 100 USDC, lag 12.
  const p = series((i) => BigInt(Math.trunc(1e14 * (1 + 0.0003 * Math.sin(i)))));
  assert.equal(valueAtRisk(p, 1_000_000_000n, 12), 165735n);
});
