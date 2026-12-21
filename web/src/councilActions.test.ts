import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair, scValToNative, StrKey } from "@stellar/stellar-sdk";
import { buildAction } from "./councilActions.ts";

const vault = StrKey.encodeContract(Buffer.alloc(32, 1));
const agent = Keypair.random().publicKey();

test("approve-bill encodes Call(vault, approve, [id])", () => {
  const { action, memo } = buildAction("approve-bill", { proposal: 3 }, vault, agent);
  const [tag, target, fn, args] = scValToNative(action);
  assert.equal(tag, "Call");
  assert.equal(target, vault);
  assert.equal(fn, "approve");
  assert.deepEqual(args, [3]);
  assert.match(memo, /#3/);
});

test("withdraw and renew-agent carry their arguments", () => {
  const to = Keypair.random().publicKey();
  assert.deepEqual(scValToNative(buildAction("withdraw", { address: to, amount: 2_500_000_000n }, vault, agent).action)[3], [to, 2_500_000_000n]);
  const [, , fn, args] = scValToNative(buildAction("renew-agent", { days: 90 }, vault, agent, 1_000_000_000).action);
  assert.equal(fn, "set_agent");
  assert.deepEqual(args, [agent, 1_000_000n + 90n * 86400n]);
});

test("missing or bad input is refused before anything is signed", () => {
  assert.throws(() => buildAction("approve-bill", {}, vault, agent));
  assert.throws(() => buildAction("withdraw", { address: agent, amount: 0n }, vault, agent));
  assert.throws(() => buildAction("renew-agent", { days: 0 }, vault, agent));
});
