import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { rpc } from "@stellar/stellar-sdk";
import { investRound, round } from "./round.ts";
import { PatientServer, refusal } from "./vault.ts";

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

test("a busy server is asked again; an unreadable savings position then stops the treasury step, never read as empty", async (ctx) => {
  // What the public testnet server answered on 25 Dec 2026: a plain object, not an Error.
  const full = { code: -32603, message: "preflight queue full; retry later" };
  const answers: unknown[] = [];
  const asked = ctx.mock.method(rpc.Server.prototype, "simulateTransaction", async () => { const a = answers.shift(); if (a !== "ok") throw a; return a as any; });
  const sent = ctx.mock.method(rpc.Server.prototype, "sendTransaction", async () => { throw full; });
  const ask = async (...a: unknown[]) => {
    answers.splice(0, 9, ...a); asked.mock.resetCalls();
    const s = new PatientServer("https://rpc.example"); s.waits = [1, 1, 1];
    const got = await s.simulateTransaction({} as any).catch((e) => e);
    return [got, asked.mock.callCount()];
  };
  assert.deepEqual(await ask(full, full, "ok"), ["ok", 3]);
  assert.deepEqual(await ask(full, full, full, full, "ok"), [full, 4], "it gives up in the end, and says why");
  const refused = new Error("HostError: Error(Contract, #4)");
  assert.deepEqual(await ask(refused, "ok"), [refused, 1], "a real refusal is never asked again");
  // Ledger reads too: on 25 and 31 Dec 2026 one busy answer to a run's first read ended the whole run.
  const read = ctx.mock.method(rpc.Server.prototype, "_getLedgerEntries", async () => { if (read.mock.callCount() < 2) throw full; return { entries: [], latestLedger: 7 } as any; });
  const s = new PatientServer("https://rpc.example"); s.waits = [1, 1, 1];
  assert.equal((await s.getLedgerEntries()).latestLedger, 7);
  assert.equal(read.mock.callCount(), 3);
  assert.equal(refusal(full), full.message, "and when it gives up, the log says why, not [object Object]");
  await assert.rejects(new PatientServer("https://rpc.example").sendTransaction({} as any));
  assert.equal(sent.mock.callCount(), 1, "sending is never repeated");

  const lines = await round(vault, [], { savings: "CSAVINGS" });
  const t = lines.find((l) => l.memo === "idle cash");
  assert.ok(t, "the treasury step reports");
  assert.equal(t.action, "error");
  assert.match(t.reason, /could not read cash or savings: rpc unavailable/);
  assert.deepEqual(moves, []);
});

/** 100 spare tokens to lend, or 100 lent and needed for bills; touching prices or proofs is recorded. */
const T = 10_000_000n;
const cash = (over: object) => {
  const did: string[] = [];
  const v: any = {
    ...vault, id: "CV", balance: async () => 100n * T, policy: async () => ({ cash_buffer: 0n }), dueSoon: async () => 0n, spare: async () => 100n * T, positions: async () => [],
    risk: async () => { did.push("risk"); return null; }, recall: async () => { did.push("recall"); return { hash: "x" }; }, ...over,
  };
  return { v, did };
};
const opts = { savings: "CSAVINGS", minMove: T };

test("a bills round never starts on an investment, so no bill waits for prices or a proof", async () => {
  const { v, did } = cash({});
  const [line] = await round(v, [], { ...opts, billsOnly: true });
  assert.equal(line.action, "none");
  assert.match(line.reason, /separate invest run/);
  assert.equal(did.length, 0);
  did.length = 0;
  await investRound(v, opts); // the invest run is the one that looks
  assert.equal(did[0], "risk");
});

test("a bills round still brings savings home for bills; the invest run leaves that to it", async () => {
  const lent = { balance: async () => 0n, spare: async () => 0n, dueSoon: async () => 50n * T, positions: async () => [{ target: "CSAVINGS", amount: 100n * T }] };
  const bills = cash(lent), invest = cash(lent);
  await round(bills.v, [], { ...opts, billsOnly: true });
  assert.deepEqual(bills.did, ["recall"]);
  const [line] = await investRound(invest.v, opts);
  assert.equal(line.action, "none");
  assert.deepEqual(invest.did, []);
});

test("the workflows keep bills apart from the prover, and one job at a time on the agent's key", () => {
  const read = (f: string) => readFileSync(new URL(`../../.github/workflows/${f}`, import.meta.url), "utf8");
  const bills = read("agent.yml"), invest = read("invest.yml");
  assert.doesNotMatch(bills, /needs:|prepare-proofs|risczero/);
  assert.match(bills, /round --all --bills/);
  for (const w of [bills, invest]) assert.match(w, /group: fisc-agent-key/);
  const [prove, agent] = invest.split(/^  invest:$/m);
  assert.doesNotMatch(prove, /secrets\./); // the prover's job never sees a key
  assert.doesNotMatch(agent, /prepare-proofs|risczero|round --all/);
});
