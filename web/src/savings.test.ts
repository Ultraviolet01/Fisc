import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { scValToNative } from "@stellar/stellar-sdk";
import { BLEND_USDC, CIRCLE_USDC, LEND_TARGET, lendingSteps, MIN_LEND, onlySaves, riskPolicy, tokenOf, waitingLend } from "./savings.ts";
import { bufferUnits } from "./model.ts";
import { vaultCallArgs } from "./councilActions.ts";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
test("a bills company holds Circle USDC and a savings company Blend's", () => {
  assert.equal(tokenOf("bills"), CIRCLE_USDC);
  assert.equal(tokenOf("savings"), BLEND_USDC);
  assert.notEqual(CIRCLE_USDC, BLEND_USDC);
});
test("the site allows the same target and minimum the agent uses", () => {
  assert.ok(read("../../agent/src/risk-config.ts").includes(`BLEND_ADAPTER = "${LEND_TARGET}"`));
  const min = read("../../.github/workflows/agent.yml").match(/FISC_MIN_MOVE: "(\d+)"/g)!;
  assert.ok(min.every((m) => m === `FISC_MIN_MOVE: "${MIN_LEND / 10_000_000n}"`));
});
test("lending asks only for the signatures still missing, the limit first", () => {
  assert.deepEqual(lendingSteps({ risk: false, allowed: false }).map((x) => x.method), ["set_risk", "set_target"]);
  assert.deepEqual(lendingSteps({ risk: true, allowed: false }).map((x) => x.method), ["set_target"]);
  assert.deepEqual(lendingSteps({ risk: true, allowed: true }), []);
});
test("a council files the same two calls", () => {
  const [risk, target] = lendingSteps({ risk: false, allowed: false });
  const r = vaultCallArgs(risk.method, risk.args, LEND_TARGET)!;
  const m = scValToNative(r[0]);
  assert.deepEqual(Object.keys(m), ["image_id", "lag", "limit_bps", "prices", "verifier"]); // a contract struct: names sorted
  assert.equal(m.prices, riskPolicy().prices);
  assert.equal(m.image_id.length, 32);
  assert.deepEqual(vaultCallArgs(target.method, target.args, LEND_TARGET)!.map((v) => scValToNative(v)), [LEND_TARGET, true]);
});
test("a cash buffer may be zero, but not blank or negative", () => {
  assert.equal(bufferUnits("0"), 0n);
  assert.equal(bufferUnits("0.00"), 0n);
  assert.equal(bufferUnits("5"), 50_000_000n);
  for (const bad of ["", "-1", "0x"]) assert.throws(() => bufferUnits(bad));
});
test("a lending proposal waits only until 2 hours after its prices", () => {
  const i = { at: 10_000n, prices_at: 9_000n };
  assert.equal(waitingLend(i, 16_199), i);
  assert.equal(waitingLend(i, 16_200), undefined);
  assert.equal(waitingLend(undefined, 0), undefined);
  assert.ok(waitingLend({ at: 10_000n }, 96_399)); // older vaults: a day
});
test("savings hide bills only while none is listed there", () => {
  const lending = { risk: true, allowed: true };
  assert.equal(onlySaves({ lending, bills: [] }), true);
  assert.equal(onlySaves({ lending, bills: [{ active: false }] }), true);
  assert.equal(onlySaves({ lending, bills: [{ active: true }] }), false); // a listed bill is never hidden
  assert.equal(onlySaves({ bills: [] }), false);
});
