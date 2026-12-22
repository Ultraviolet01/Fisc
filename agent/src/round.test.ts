import { test } from "node:test";
import assert from "node:assert/strict";
import { round } from "./round.ts";

// A vault whose savings positions cannot be read (say, the RPC is down).
const moves: string[] = [];
const vault: any = {
  paused: async () => false,
  balance: async () => 0n,
  policy: async () => ({ cash_buffer: 2_000n }),
  dueSoon: async () => 1_500n,
  spare: async () => 0n,
  positions: async () => { throw new Error("rpc unavailable"); },
  recall: async () => { moves.push("recall"); return { hash: "x" }; },
  proposeInvest: async () => { moves.push("invest"); return { hash: "x", id: 1 }; },
  bills: async () => [],
  proposals: async () => [],
};

test("an unreadable savings position stops the treasury step; it is never read as empty", async () => {
  const lines = await round(vault, [], { savings: "CSAVINGS" });
  const t = lines.find((l) => l.memo === "idle cash");
  assert.ok(t, "the treasury step reports");
  assert.equal(t.action, "error");
  assert.match(t.reason, /could not read cash or savings: rpc unavailable/);
  assert.deepEqual(moves, []);
});
