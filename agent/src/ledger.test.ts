// Payment history and past bills come from the vault, not from what the agent remembers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const STATE = join(mkdtempSync(join(tmpdir(), "fisc-ledger-")), "state.json");
process.env.FISC_STATE = STATE; // read when config.ts loads
delete process.env.TELEGRAM_BOT_TOKEN;
delete process.env.FISC_ALERT_URL;
const { round } = await import("./round.ts");
const { approvedPayments, copyOf } = await import("./ledger.ts");
const { unlisted } = await import("./duplicate.ts");
const { Check } = await import("./guard.ts");

const NOW = BigInt(Math.floor(Date.now() / 1000)), DAY = 86_400n;
type B = { id: number; payee: string; amount: bigint; period: bigint; next_due: bigint; memo: string; active: boolean };
type P = { id: number; bill_id: number; payee: string; amount: bigint; due: bigint; reason: string; status: number };

/** The contract's bookkeeping, including its 50-newest limit on closed records. */
class Fake {
  id: string;
  b: B[] = [];
  p: P[] = [];
  paid: number[] = [];
  reads = 0;
  broken = false;
  constructor(id: string) { this.id = id; }
  bill_(payee: string, memo: string, amount: bigint, due = NOW, active = true, period = 0n) { this.b.push({ id: this.b.length + 1, payee, memo, amount, period, next_due: due, active }); return this.b.length; }
  approve(id: number) { const p = this.p[id - 1]; p.status = 1; this.settle(p.bill_id); }
  settle(id: number) { const b = this.b[id - 1]; if (b.period) b.next_due += b.period; else b.active = false; }
  newest = <T extends { id: number }>(all: T[], open: (x: T) => boolean) => all.filter((x) => open(x) || x.id > all.length - 50).map((x) => ({ ...x }));
  // The part of Vault the round uses.
  bills = async () => this.newest(this.b, (b) => b.active);
  proposals = async () => this.newest(this.p, (p) => p.status === 0);
  bill = async (id: number) => { this.reads++; if (this.broken) throw new Error("rpc unavailable"); return this.b[id - 1]; };
  proposal = async (id: number) => { this.reads++; if (this.broken) throw new Error("rpc unavailable"); return this.p[id - 1]; };
  check = async (id: number) => (this.b[id - 1].next_due > NOW + 3n * DAY ? Check.NotDue : Check.Ok);
  pay = async (id: number) => { this.paid.push(id); this.settle(id); return { hash: "h", result: null }; };
  propose = async (id: number, reason: string) => {
    const b = this.b[id - 1];
    if (this.p.some((p) => p.status === 0 && p.bill_id === id && p.due === b.next_due)) throw new Error("Error(Contract, #13)");
    this.p.push({ id: this.p.length + 1, bill_id: id, payee: b.payee, amount: b.amount, due: b.next_due, reason, status: 0 });
    return { hash: "h", result: this.p.length };
  };
  paused = async () => true; // no treasury step
}
const run = async (v: Fake, reviewer?: any) => (await round(v as any, [], { reviewer })).map((l) => `${l.bill} ${l.action} ${l.reason.split(":")[0]}`);
const forget = () => { if (existsSync(STATE)) rmSync(STATE); };

test("a new payee: the first bill goes to the owners; once they approve it the next one is paid alone", async () => {
  const v = new Fake("V1");
  v.bill_("GN", "Northwind Hosting monthly", 100n, NOW, true, 30n * DAY);
  assert.deepEqual(await run(v), ["1 propose firstpay"]);
  assert.deepEqual(await run(v), ["1 waiting AlreadyProposed (#13)"]); // approving the payee alone changes nothing
  v.approve(1);
  v.b[0].next_due = NOW; // next month
  const seen: bigint[][] = [];
  const reviewer = { review: async (_b: unknown, _k: unknown, h: bigint[]) => { seen.push(h); return { verdict: "pay", reason: "routine" }; } };
  assert.deepEqual(await run(v, reviewer), ["1 pay inside every rule; Claude"]);
  assert.deepEqual(seen, [[100n]], "the reviewer sees the approved payment");
  assert.deepEqual(v.paid, [1]);
});

test("a rejected proposal is not a payment", async () => {
  const v = new Fake("V2");
  v.bill_("GN", "Hosting A", 100n);
  await run(v);
  v.p[0].status = 2;
  v.b[0].active = false;
  v.bill_("GN", "Support B", 90n);
  assert.deepEqual(await run(v), ["2 propose firstpay"]);
});

test("history survives a lost state file, is counted once, and is each vault's own", async () => {
  const v = new Fake("V3");
  v.bill_("GN", "Hosting A", 100n);
  await run(v);
  v.approve(1);
  forget();
  const state = { history: {} } as any;
  for (let i = 0; i < 3; i++) await approvedPayments(v as any, await v.proposals() as any, state);
  assert.deepEqual(state.history, { "V3/GN": ["100"] });
  v.bill_("GN", "Support B", 110n);
  assert.deepEqual(await run(v), ["2 pay inside every rule"]);
  const other = new Fake("V4");
  other.bill_("GN", "Support B", 110n);
  assert.deepEqual(await run(other), ["1 propose firstpay"]);
});

test("the owners' approvals set the usual amount too: a jump above it is still held", async () => {
  const v = new Fake("V5");
  v.bill_("GN", "Hosting A", 100n);
  await run(v);
  v.approve(1);
  v.bill_("GN", "Hosting B", 126n);
  assert.deepEqual(await run(v), ["2 propose spike"]);
});

test("an approval older than the vault's list of 50 still counts, and is read only once", async () => {
  const v = new Fake("V6");
  v.p.push({ id: 1, bill_id: 1, payee: "GN", amount: 100n, due: 0n, reason: "x", status: 1 });
  for (let i = 2; i <= 80; i++) v.p.push({ id: i, bill_id: i, payee: "GX", amount: 5n, due: 0n, reason: "x", status: 2 });
  const state = { history: {} } as any;
  assert.deepEqual((await approvedPayments(v as any, await v.proposals() as any, state)).map((p) => p.id), [1]);
  assert.equal(v.reads, 30);
  await approvedPayments(v as any, await v.proposals() as any, state);
  assert.equal(v.reads, 30);
  assert.deepEqual(state.history, { "V6/GN": ["100"] });
});

/** A vault where GN has been paid before, whose bill #1 is long closed: 60 newer bills followed. */
const long = (id: string) => {
  const v = new Fake(id);
  v.bill_("GN", "Northwind Hosting NW-1042", 100n, NOW - 300n * DAY, false);
  for (let i = 0; i < 60; i++) v.bill_("GX", `Other ${1000 + i}`, 5n, NOW - 200n * DAY, false);
  v.p.push({ id: 1, bill_id: 1, payee: "GN", amount: 100n, due: NOW - 300n * DAY, reason: "firstpay", status: 1 });
  return v;
};

test("a copy of an invoice paid long ago is caught, however many bills came after", async () => {
  const v = long("V7");
  assert.ok(!(await v.bills()).some((b) => b.id === 1), "the vault's list no longer has it");
  v.bill_("GN", "Northwind Hosting nw 1O42", 101n);
  assert.deepEqual(await run(v), ["62 propose duplicate"]);
  v.bill_("GN", "Northwind Hosting NW-1099", 102n);
  assert.deepEqual((await run(v))[1], "63 pay inside every rule");
});

test("if an old bill cannot be read nothing is paid on a guess, and the next round tries again", async () => {
  const v = long("V8");
  v.bill_("GN", "Northwind Hosting NW-1099", 102n);
  v.broken = true;
  assert.deepEqual(await run(v), ["62 error older bills could not be read to check for a duplicate (rpc unavailable); not paid, retried next round"]);
  assert.deepEqual([v.paid, v.p.length], [[], 1]);
  v.broken = false;
  assert.deepEqual(await run(v), ["62 pay inside every rule"]);
  await assert.rejects(unlisted([{ id: 3 }], async () => undefined), /record #1 could not be read/);
});

test("the original is not paid after its copy was", async () => {
  const v = new Fake("V9");
  v.bill_("GN", "Hosting NW-900", 95n);
  await run(v);
  v.approve(1);
  v.bill_("GN", "Northwind NW-1042", 100n, NOW + 10n * DAY); // the original, not due yet
  v.bill_("GN", "Northwind nw 1O42", 100n); // the copy, due sooner
  assert.deepEqual(await run(v), ["2 skip NotDue", "3 propose duplicate"]);
  v.approve(2); // the owners pay the copy
  v.b[1].next_due = NOW;
  assert.deepEqual(await run(v), ["2 propose duplicate"]);
  assert.match(v.p[2].reason, /duplicate/);
  assert.deepEqual(v.paid, []);
});

test("a rejected copy does not stop the original", async () => {
  const bills = [{ id: 2, payee: "GN", memo: "Northwind NW-1042", amount: 100n, next_due: NOW }, { id: 3, payee: "GN", memo: "Northwind nw 1042", amount: 100n, next_due: NOW }] as any;
  const it = { id: 2, payee: "GN", memo: "Northwind NW-1042", amount: 100n, due: NOW };
  assert.equal(copyOf(it, bills, []), undefined);
  assert.match(copyOf(it, bills, [{ id: 1, bill: 3, payee: "GN", amount: 100n, due: NOW }])!, /which you have paid/);
});
