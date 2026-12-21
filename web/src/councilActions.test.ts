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

test("every owner call the dashboard makes can go through the council", async () => {
  const { vaultCallArgs, vaultCall } = await import("./councilActions.ts");
  const C = "CBQJ453MSJBGUD2LFN5ONRLODWM4NTPI63IH5OTV52OD5UVXQUHLRZ23";
  const G = "GCFGWY7RQBGJFVCHFRLSV7V62YMB463JD2NOGS4ERR5VJSA5626KI7OO";
  const policy = vaultCallArgs("set_policy", { policy: { per_payment_cap: 1n, daily_cap: 2n, cash_buffer: 3n } }, C)!;
  assert.deepEqual(Object.keys(scValToNative(policy[0])), ["cash_buffer", "daily_cap", "per_payment_cap"]);
  const pause = vaultCallArgs("pause", {}, C)!;
  assert.equal(pause.length, 1); // the caller is the council itself
  assert.equal(vaultCallArgs("add_bill", { payee: G, amount: 5n, period: 0n, first_due: 1n, memo: "Hosting" }, C)!.length, 5);
  assert.equal(vaultCallArgs("transfer", {}, C), undefined);
  assert.equal((scValToNative(vaultCall(C, "unpause", [])) as unknown[]).length, 4);
});
