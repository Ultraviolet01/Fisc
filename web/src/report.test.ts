import { test } from "node:test";
import assert from "node:assert/strict";
import { buildReport, movementOf, periodLabel, units } from "./report.ts";
import type { Snapshot, VaultEvent } from "./chain.ts";

const D = 10_000_000n;
const OWNER = "GOWNER", NW = "GNORTHWIND", ATLAS = "GATLAS", ME = "GDEPOSITOR", BLEND = "CBLEND";
const snap: Snapshot = {
  spare: 1n * D, dueSoon: 2n * D, positions: [[BLEND, 3n * D]], agentExpires: 4_000_000_000n, owner: OWNER, agent: "GAGENT",
  token: "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA", balance: 10n * D, spentToday: 24n * D / 10n, paused: false,
  policy: { per_payment_cap: 5n * D, daily_cap: 8n * D, cash_buffer: 3n * D },
  bills: [
    { id: 1, payee: NW, amount: 24n * D / 10n, period: 30n * 86400n, next_due: 1_767_000_000n, memo: "Northwind monthly", active: true },
    { id: 2, payee: ATLAS, amount: 6n * D, period: 0n, next_due: 1_766_000_000n, memo: "=HYPERLINK(\"evil\")", active: true },
  ],
  checks: { 1: 4, 2: 7 },
  proposals: [{ id: 0, bill_id: 2, payee: ATLAS, amount: 6n * D, due: 1_766_000_000n, reason: "overcap", status: { tag: "Open" } }],
  payees: { [NW]: 1, [ATLAS]: 0 },
};
const t0 = Date.parse("2026-12-20T10:00:00Z");
const ev = (kind: string, at: number, tx: string, topic: unknown[], value: unknown): VaultEvent => ({ kind, at, tx, topic: [kind, ...topic], value });
const events = [
  ev("paid", t0, "tx1", [1n, "agent"], [NW, 24n * D / 10n]),
  ev("proposed", t0 + 1000, "tx2", [0n], [ATLAS, 6n * D, "overcap"]),
  ev("invest", t0 + 2000, "tx3", [BLEND], 3n * D),
  ev("paid", Date.parse("2026-11-01T00:00:00Z"), "tx0", [9n, "owner"], [NW, 1n * D]),
];
const flows = [
  { at: t0 - 1000, delta: 20n * D, peer: ME, tx: "tx9" },
  { at: t0, delta: -24n * D / 10n, peer: NW, tx: "tx1" },
  { at: t0 + 2000, delta: -3n * D, peer: BLEND, tx: "tx3" },
];
const name = (a: string) => ({ [NW]: "Northwind", [ATLAS]: "Atlas", [BLEND]: "Blend pool" })[a] ?? a;

test("units keeps 7 decimals", () => {
  assert.equal(units(24n * D / 10n), 2.4);
  assert.equal(units(-1n), -1e-7);
});

test("period labels", () => {
  assert.equal(periodLabel(), "All time");
  assert.equal(periodLabel({ from: Date.parse("2026-12-01T00:00:00Z"), to: null }), "2026-12-01 to present");
});

test("ledger names each movement from the vault event in the same transaction", () => {
  const byTx = new Map(events.map((e) => [e.tx, [e]]));
  assert.deepEqual(movementOf(flows[0], byTx, OWNER, name), { movement: "Deposit", by: ME });
  assert.deepEqual(movementOf(flows[1], byTx, OWNER, name), { movement: "Bill payment", by: "Fisc alone, inside the caps" });
  assert.equal(movementOf(flows[2], byTx, OWNER, name).movement, "To lending (invest)");
});

test("the workbook has five sheets with the right rows", () => {
  const sheets = buildReport({ vaultId: "CVAULT", company: "Demo", tokenName: "Circle USDC", snap, events, flows, name, now: t0 + 5000, range: { from: Date.parse("2026-12-01T00:00:00Z"), to: null } });
  assert.deepEqual(sheets.map((s) => s.name), ["Summary", "Activity", "Payments", "Ledger", "Wallets"]);
  const [summary, activity, payments, ledger, wallets] = sheets;
  const get = (k: string) => summary.rows.find((r) => r[0] === k)?.[1];
  assert.equal(get("Total treasury (USDC)"), 13);
  assert.equal(get("Paid by Fisc alone"), 1);
  assert.equal(get("Paid on the owner's approval"), 0, "the November payment is outside the period");
  assert.equal(get("Proposed to the owner"), 1);
  assert.equal(get("Deposited (USDC)"), 20);
  assert.equal(get("Paid out for bills (USDC)"), 2.4);
  assert.equal(get("Money"), "Circle USDC");
  assert.equal(activity.rows.length, 3);
  assert.equal(activity.rows[1][8], "Over the per-payment cap");
  assert.equal(activity.rows[0][10], "https://stellar.expert/explorer/testnet/tx/tx1");
  assert.equal(payments.rows[0][1], "=HYPERLINK(\"evil\")", "bill text is kept as written (the writer marks it as text)");
  assert.match(String(payments.rows[0][8]), /Waiting for the owner \(proposal #0: Over the per-payment cap\)/);
  assert.equal(payments.rows[1][8], "Not due yet");
  assert.equal(payments.rows[1][7], "Every 30 days");
  assert.equal(ledger.rows.length, 3);
  assert.equal(ledger.rows[1][2], -2.4);
  assert.equal(wallets.rows.length, 2);
  assert.equal(wallets.rows[0][5], 7, "above the buffer: 10 − 3");
});
