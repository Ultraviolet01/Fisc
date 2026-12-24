// The agent's own payments are read back from the chain: none lost, none counted twice.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const STATE = join(mkdtempSync(join(tmpdir(), "fisc-own-")), "state.json");
process.env.FISC_STATE = STATE; // read when config.ts loads
delete process.env.TELEGRAM_BOT_TOKEN;
delete process.env.FISC_ALERT_URL;
const { round } = await import("./round.ts");
const { readOwnPayments, syncOwn, takeOwn, noteOwn } = await import("./ownpay.ts");
const { historyOf, loadState, saveState } = await import("./config.ts");
const { Check } = await import("./guard.ts");
type State = ReturnType<typeof loadState>;

let n = 0;
const op = (from: string, to: string, amount: string, hash = `h${++n}`, ok = true, type = "transfer") => ({ transaction_hash: hash, transaction_successful: ok, asset_balance_changes: [{ type, from, to, amount }] });
/** Horizon, serving each account's operations oldest first, 200 a page. */
const horizon = (accounts: Record<string, object[]>, calls: string[] = []) =>
  (async (url: string | URL | Request) => {
    calls.push(String(url));
    const u = new URL(String(url)), all = accounts[u.pathname.split("/")[2]];
    if (!all) return new Response("{}", { status: 404 });
    const at = Number(u.searchParams.get("cursor") ?? 0);
    return Response.json({ _embedded: { records: all.map((o, i) => ({ paging_token: String(i + 1), ...o })).slice(at, at + 200) } });
  }) as typeof fetch;
const past = (s: State, key = "CV/GN") => historyOf(s, key).map(Number);

test("a lost file is rebuilt: every payment the agent made, under the right vault and payee", async () => {
  const s: State = { history: {} };
  const ops = [op("CV", "GN", "0.5000000"), op("CW", "GN", "7.0000000"), op("CV", "GA", "1.0000001"), op("CV", "GN", "0.1")];
  assert.equal(await readOwnPayments(s, ["GAGENT"], { fetch: horizon({ GAGENT: ops }) }), true);
  takeOwn(s, "CV");
  assert.deepEqual([past(s), past(s, "CV/GA"), past(s, "CW/GN")], [[5_000_000, 1_000_000], [10_000_001], []]);
  takeOwn(s, "CW");
  assert.deepEqual(past(s, "CW/GN"), [70_000_000]);
});

test("only a vault paying a bill counts: not a failed one, a loan to Blend, money in, or a mint", async () => {
  const s: State = { history: {} };
  const ops = [op("CV", "GN", "1.0", "f", false), op("CV", "CBLEND", "2.0"), op("GX", "CV", "3.0"), op("CV", "GN", "4.0", "m", true, "mint"), { transaction_hash: "none", transaction_successful: true }];
  await readOwnPayments(s, ["GAGENT"], { fetch: horizon({ GAGENT: ops }) });
  assert.deepEqual(s.own!.waiting, {});
});

test("nothing is counted twice: not on the next read, nor when the agent already noted it", async () => {
  const s: State = { history: {} };
  const ops = [op("CV", "GN", "1.0")], web = () => horizon({ GAGENT: ops });
  await readOwnPayments(s, ["GAGENT"], { fetch: web() });
  takeOwn(s, "CV");
  s.history["CV/GN"].push("20000000"); // the round pays 2 and notes it
  noteOwn(s, "mine");
  ops.push(op("CV", "GN", "2.0", "mine"), op("CV", "GN", "2.0", "unsaved")); // the second: paid, then the run died before saving
  for (let i = 0; i < 3; i++) { await readOwnPayments(s, ["GAGENT"], { fetch: web() }); takeOwn(s, "CV"); }
  assert.deepEqual(past(s), [10_000_000, 20_000_000, 20_000_000]);
  assert.deepEqual(s.own!.mine, [], "a hash is forgotten once read back");
});

test("a file saved before this existed gains only what it was missing", async () => {
  const s: State = { history: { "CV/GN": ["24000000", "5000000", "1000000"] } }; // 2.4 was the owners' approval
  await readOwnPayments(s, ["GAGENT"], { fetch: horizon({ GAGENT: [op("CV", "GN", "0.5"), op("CV", "GN", "0.1"), op("CV", "GN", "0.1")] }) });
  takeOwn(s, "CV");
  assert.deepEqual(past(s), [24_000_000, 5_000_000, 1_000_000, 1_000_000]);
});

test("long histories are read page by page, a replaced key's too, and later reads start where the last ended", async () => {
  const s: State = { history: {} }, calls: string[] = [];
  const many = Array.from({ length: 450 }, (_, i) => op("CV", "GN", `${i + 1}.0`));
  const web = horizon({ GAGENT: many, GOLD: [op("CV", "GOLDPAYEE", "9.0")] }, calls);
  assert.equal(await readOwnPayments(s, ["GAGENT", "GOLD"], { fetch: web }), true);
  assert.equal(calls.length, 4);
  assert.equal(s.own!.waiting.CV.length, 451);
  calls.length = 0;
  await readOwnPayments(s, ["GAGENT", "GOLD"], { fetch: web });
  assert.match(calls[0], /cursor=450$/);
  assert.equal(s.own!.waiting.CV.length, 451);
});

test("a history that could not be read to the end is not called complete, and picks up where it stopped", async () => {
  const s: State = { history: {} }, web = horizon({ GAGENT: Array.from({ length: 450 }, () => op("CV", "GN", "1.0")) });
  assert.equal(await readOwnPayments(s, ["GAGENT"], { fetch: web, maxPages: 1 }), false);
  assert.equal(await readOwnPayments(s, ["GAGENT"], { fetch: web }), true);
  assert.equal(s.own!.waiting.CV.length, 450);
  const bad: [string, typeof fetch][] = [
    ["down", async () => { throw new Error("offline"); }],
    ["503", async () => new Response("busy", { status: 503 })],
    ["odd", async () => Response.json({ hello: 1 })],
    ["amount", horizon({ GAGENT: [op("CV", "GN", "1e9")] })],
  ];
  for (const [name, fetch] of bad) {
    const fresh: State = { history: {} };
    await assert.rejects(readOwnPayments(fresh, ["GAGENT"], { fetch }), Error, name);
    assert.deepEqual(fresh.own?.done, {}, name);
  }
});

/** One due bill of 10 USDC to a payee the owners have paid 10 before. */
const vault = (paid: number[]) => {
  const b = { id: 2, payee: "GN", memo: "Hosting January", amount: 100_000_000n, period: 0n, next_due: BigInt(Math.floor(Date.now() / 1000)), active: true };
  const p = { id: 1, bill_id: 1, payee: "GN", amount: 100_000_000n, due: 1n, reason: "firstpay", status: 1 };
  const old = { ...b, id: 1, memo: "Setup work", amount: 100_000_000n, next_due: 1n, active: false };
  return { id: "CV", bills: async () => [old, b], proposals: async () => [p], bill: async () => old, proposal: async () => p, check: async () => Check.Ok, paused: async () => true, pay: async (id: number) => { paid.push(id); return { hash: "paid", result: null }; }, propose: async () => ({ hash: "p", result: 2 }) } as any;
};
const forget = () => { if (existsSync(STATE)) rmSync(STATE); };

test("a round after losing the file knows what the agent paid itself, so an unusual amount is still held", async () => {
  // The owners approved 10 once; the agent then paid 1 three times. 10 is far above usual.
  forget();
  const s = loadState();
  await readOwnPayments(s, ["GAGENT"], { fetch: horizon({ GAGENT: [op("CV", "GN", "1.0"), op("CV", "GN", "1.0"), op("CV", "GN", "1.0")] }) });
  saveState(s);
  const paid: number[] = [];
  const lines = await round(vault(paid), [], {});
  assert.deepEqual(paid, []);
  assert.match(lines[0].reason, /spike/);
  assert.deepEqual(past(loadState()), [100_000_000, 10_000_000, 10_000_000, 10_000_000], "the agent's own payments are the newest");
});

test("with the history unread, a round pays nothing; once read, it pays and notes the hash", async () => {
  forget();
  const paid: number[] = [];
  const held = await round(vault(paid), [], { historyUnread: true });
  assert.equal(held[0].action, "error");
  assert.match(held[0].reason, /could not be read back/);
  assert.deepEqual(paid, []);
  assert.equal((await round(vault(paid), [], {}))[0].action, "pay");
  assert.deepEqual(paid, [2]);
  assert.deepEqual(loadState().own!.mine, ["paid"]);
});

const down = (async () => new Response("busy", { status: 503 })) as typeof fetch;
/** Horizon that answers for some accounts and fails for the rest. */
const failingFor = (bad: string, web: typeof fetch) => ((u: any, i: any) => (String(u).includes(`/${bad}/`) ? down(u, i) : web(u, i))) as typeof fetch;

test("a past key added later must be read to its end itself: an error or a page limit leaves the history unread, and nothing is paid", async () => {
  forget();
  const web = horizon({ GAGENT: [op("CV", "GN", "10.0")], GOLD: Array.from({ length: 250 }, () => op("CV", "GN", "10.0")) });
  assert.equal(await syncOwn(["GAGENT"], { fetch: web }), true);
  assert.equal(await syncOwn(["GAGENT"], { fetch: down }), true, "Horizon down, all read before: the saved copy will do");
  assert.equal(await syncOwn(["GAGENT", "GOLD"], { fetch: failingFor("GOLD", web) }), false, "the new key could not be read");
  const paid: number[] = [];
  assert.equal((await round(vault(paid), [], { historyUnread: true }))[0].action, "error");
  assert.deepEqual(paid, []);
  assert.equal(await syncOwn(["GAGENT", "GOLD"], { fetch: web, maxPages: 2 }), false, "the new key was read only in part");
  assert.equal(await syncOwn(["GAGENT", "GOLD"], { fetch: down }), false, "and stays incomplete while Horizon is down");
  assert.equal(await syncOwn(["GAGENT"], { fetch: down }), true, "the first key alone is still complete");
  assert.equal(await syncOwn(["GAGENT", "GOLD"], { fetch: web }), true);
  assert.equal(loadState().own!.waiting.CV.length, 251, "every payment of both keys, once");
});

test("a file from the version with one flag for all vouches only for the accounts it had read", async () => {
  forget();
  saveState({ history: {}, own: { cursor: { GAGENT: "1" }, waiting: {}, mine: [], read: true } });
  assert.equal(await syncOwn(["GAGENT", "GOLD"], { fetch: down }), false);
  assert.equal(await syncOwn(["GAGENT"], { fetch: down }), true);
  assert.equal("read" in loadState().own!, false);
});

test("a first read that stops halfway resumes exactly: nothing lost or doubled, even with rounds in between", async () => {
  forget();
  // The file holds one payment of 1. The chain has 250 of 1, over two pages.
  saveState({ history: { "CV/GN": ["10000000"] } });
  const web = horizon({ GAGENT: Array.from({ length: 250 }, () => op("CV", "GN", "1.0")) });
  assert.equal(await syncOwn(["GAGENT"], { fetch: web, maxPages: 1 }), false);
  await round(vault([]), [], { historyUnread: true });
  assert.equal(loadState().own!.waiting.CV.length, 199, "a round on an unread history leaves these waiting");
  assert.equal(await syncOwn(["GAGENT"], { fetch: web }), true);
  assert.equal(loadState().own!.waiting.CV.length, 249);
  assert.deepEqual(loadState().own!.held, { "CV/GN": [] }, "everything saved is explained");
});

test("a past key added later: payments the saved history already holds are not counted twice, and no real one is dropped", async () => {
  forget();
  // Saved before hashes were noted: the owners approved 3; the old key paid 1 and 2; the current key paid 2.
  saveState({ history: { "CV/GN": ["30000000", "10000000", "20000000", "20000000"] }, settled: { CV: { 1: [1, "GN", "30000000", "1"], 2: 0 } } });
  const web = horizon({ GAGENT: [op("CV", "GN", "2.0")], GOLD: [op("CV", "GN", "1.0"), op("CV", "GN", "2.0"), op("CV", "GN", "3.0")] });
  assert.equal(await syncOwn(["GAGENT"], { fetch: web }), true);
  assert.equal(await syncOwn(["GAGENT", "GOLD"], { fetch: web }), true);
  const s = loadState();
  takeOwn(s, "CV");
  // 1 and 2 were already there. The old key's 3 was not: the 3 in the file is the owners' approval.
  assert.deepEqual([...past(s)].sort(), [10_000_000, 20_000_000, 20_000_000, 30_000_000, 30_000_000]);
});

test("an old key's payments are older than what is saved: they do not become the usual amount", async () => {
  forget();
  saveState({ history: {} });
  const web = horizon({ GAGENT: [op("CV", "GN", "1.0"), op("CV", "GN", "1.0"), op("CV", "GN", "1.0")], GOLD: [op("CV", "GN", "9.0"), op("CV", "GN", "8.0"), op("CV", "GN", "9.0")] });
  const old_first = [90_000_000, 80_000_000, 90_000_000, 10_000_000, 10_000_000, 10_000_000];
  await syncOwn(["GAGENT", "GOLD"], { fetch: web }); // both at once
  let s = loadState(); takeOwn(s, "CV");
  assert.deepEqual(past(s), old_first);
  forget();
  await syncOwn(["GAGENT"], { fetch: web }); // the old key later
  s = loadState(); takeOwn(s, "CV"); saveState(s);
  await syncOwn(["GAGENT", "GOLD"], { fetch: web });
  s = loadState(); takeOwn(s, "CV");
  assert.deepEqual(past(s), old_first);
});

test("once a key is read to its end, its next payment always counts, whatever amounts are left unmatched", async () => {
  forget();
  saveState({ history: { "CV/GN": ["10000000"] } }); // from a key not configured
  const ops: object[] = [], web = horizon({ GAGENT: ops });
  await syncOwn(["GAGENT"], { fetch: web });
  ops.push(op("CV", "GN", "1.0")); // paid, then the run died before saving
  await syncOwn(["GAGENT"], { fetch: web });
  const s = loadState(); takeOwn(s, "CV");
  assert.deepEqual(past(s), [10_000_000, 10_000_000]);
});
