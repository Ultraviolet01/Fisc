import { test } from "node:test";
import assert from "node:assert/strict";
import { vaultsToServe } from "./registry.ts";

test("a round serves the main vault and every registered vault that chose this agent", async () => {
  const chain: Record<string, { agent: string; expires: bigint }> = {
    MAIN: { agent: "ME", expires: 200n },
    FOUNDER: { agent: "ME", expires: 200n },
    OTHER: { agent: "SOMEONE", expires: 200n },
    OLD: { agent: "ME", expires: 50n },
  };
  const read = async (id: string) => {
    if (!chain[id]) throw new Error("no such contract");
    return chain[id];
  };
  const r = await vaultsToServe("ME", "MAIN", ["MAIN", "FOUNDER", "OTHER", "OLD", "GONE"], read, 100n);
  assert.deepEqual(r.serve, ["MAIN", "FOUNDER"]);
  assert.deepEqual(r.skipped.map((s) => `${s.id}:${s.why.split(":")[0]}`), ["OTHER:another agent key", "OLD:agent key expired", "GONE:unreadable"]);
});

import { rejectedDues } from "./round.ts";
test("the agent remembers which bill due dates the owners rejected", () => {
  const r = rejectedDues([
    { bill_id: 4, due: 1766275200n, status: 2 },
    { bill_id: 4, due: 1766275200n, status: { tag: "Rejected" } },
    { bill_id: 1, due: 5n, status: { tag: "Open" } },
    { bill_id: 2, due: 6n, status: 1 },
  ]);
  assert.deepEqual([...r], ["4:1766275200"]);
});

import { proveInvestment } from "./round.ts";
test("an investment is proven before it is sent, or not sent at all", async () => {
  const risk = { prices: "P", verifier: "V", image_id: Buffer.alloc(32), limit_bps: 500, lag: 12 };
  const flat = Array.from({ length: 40 }, (_, i) => ({ ts: BigInt(i * 300), price: 100_000_000_000_000n }));
  const wild = flat.map((p, i) => ({ ...p, price: 100_000_000_000_000n - BigInt(i) * 2_000_000_000_000n })); // falls 2% a step
  const vault = (r: unknown) => ({ risk: async () => r }) as any;
  let proved = 0;
  const deps = (w: typeof flat, prover = true) => ({
    readWindow: async () => w,
    proverAvailable: () => prover,
    prove: () => (proved++, { var: "0", seal: "ab" }) as any,
    now: () => Number(w.at(-1)?.ts ?? 0) + 60, // prices a minute old
  });
  assert.deepEqual(await proveInvestment(vault(undefined), 1_000n, deps(flat)), {}); // an older vault: no proof needed
  assert.match((await proveInvestment(vault(risk), 1_000_000_000n, deps(wild))).skip!, /over the owners' limit/);
  assert.match((await proveInvestment(vault(risk), 1_000_000_000n, deps(flat, false))).skip!, /no prover/);
  assert.match((await proveInvestment(vault(risk), 1_000_000_000n, deps(flat.slice(0, 10)))).skip!, /only 10 prices/);
  assert.equal(proved, 0);
  const ok = await proveInvestment(vault(risk), 1_000_000_000n, deps(flat));
  assert.equal(proved, 1);
  assert.deepEqual(ok.proof, { var: 0n, seal: Buffer.from("ab", "hex") });
  assert.equal(ok.pricesAt, Number(flat.at(-1)!.ts));
});

test("prices are recorded before proving when ours are old, and stale prices stop the proof", async () => {
  const risk = { prices: "GATE", verifier: "V", image_id: Buffer.alloc(32), limit_bps: 500, lag: 12 };
  const at = (t0: number) => Array.from({ length: 40 }, (_, i) => ({ ts: BigInt(t0 + i * 300), price: 100_000_000_000_000n }));
  const vault = { risk: async () => risk } as any;
  const NOW = 1_000_000;
  let window = at(NOW - 3 * 3600 - 40 * 300); // newest price 3 hours old
  const recorded: string[] = [];
  const deps = (record: (p: string) => Promise<unknown>) => ({
    readWindow: async () => window,
    proverAvailable: () => true,
    prove: () => ({ var: "0", seal: "ab" }) as any,
    record,
    now: () => NOW,
  });
  // Recording brings the window up to date: the proof goes ahead.
  const ok = await proveInvestment(vault, 1_000_000_000n, deps(async (p) => { recorded.push(p); window = at(NOW - 39 * 300 - 60); }));
  assert.deepEqual(recorded, ["GATE"]);
  assert.ok(ok.proof);
  // Reflector has nothing newer: no proof, a plain reason.
  window = at(NOW - 3 * 3600 - 40 * 300);
  assert.match((await proveInvestment(vault, 1_000_000_000n, deps(async () => {}))).skip!, /over 30 minutes old/);
  // Recording fails: no proof either.
  assert.match((await proveInvestment(vault, 1_000_000_000n, deps(async () => { throw new Error("Error(Contract, #1)"); }))).skip!, /could not record/);
});

import { investDeadline } from "./vault.ts";
test("an investment proposal past its approval window no longer blocks the agent", () => {
  // Current code: 2 hours from the proof's newest price. Older code: 24 hours from the proposal.
  assert.equal(investDeadline({ id: 1, target: "T", amount: 1n, var: 0n, at: 2_000n, prices_at: 1_000n, status: 0 }), 1_000 + 2 * 3600);
  assert.equal(investDeadline({ id: 1, target: "T", amount: 1n, var: 0n, at: 2_000n, status: 0 }), 2_000 + 24 * 3600);
});
