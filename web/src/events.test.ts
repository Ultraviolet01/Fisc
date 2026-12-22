import { test } from "node:test";
import assert from "node:assert/strict";
import { describeEvent } from "./pages/shared.tsx";
import type { Snapshot, VaultEvent } from "./chain.ts";

const s = { bills: [], positions: [] } as unknown as Snapshot;
const ev = (kind: string, topic: unknown[], value: unknown) => ({ kind, topic: [kind, ...topic], value, at: 0 }) as unknown as VaultEvent;
const BLEND = "CCQGJYJC5Y2OJJBBKXYRBD4DHZTDEWZTO3SE7UWHDUVPPA4VVOSSVGC4";

test("a proof-gated investment (amount, value at risk) shows its amount, as older ones did", () => {
  // The live savings vault's events: invest carries (amount, var) since investing needs a proof.
  assert.equal(describeEvent(ev("invest", [BLEND], [1_000_000_000n, 146_634n]), s).amount, 1_000_000_000n);
  assert.equal(describeEvent(ev("invest", [BLEND], 2_000n), s).amount, 2_000n);
});

test("proposed and rejected investments are described, not shown as raw event names", () => {
  const p = describeEvent(ev("investp", [5], [BLEND, 1_000_000_000n, 146_634n]), s);
  assert.equal(p.amount, 1_000_000_000n);
  assert.match(p.what, /risk proof/);
  assert.match(describeEvent(ev("investr", [5], "G..."), s).what, /Rejected investment #5/);
});

test("the export shows a proof-gated investment's amount, decided by the owners", async () => {
  const { buildReport, movementOf } = await import("./report.ts");
  const snap = { ...s, spare: 0n, dueSoon: 0n, balance: 0n, spentToday: 0n, paused: false, agentExpires: 0n, owner: "GOWNER", agent: "GAGENT", token: "T",
    policy: { per_payment_cap: 0n, daily_cap: 0n, cash_buffer: 0n }, checks: {}, proposals: [], payees: {} } as unknown as Snapshot;
  const e = { ...ev("invest", [BLEND], [1_000_000_000n, 146_634n]), tx: "tx5", at: Date.parse("2026-12-22T10:00:00Z") };
  const sheets = buildReport({ vaultId: "CV", company: "Demo", tokenName: "Blend test USDC", snap, events: [e], flows: [], name: (a: string) => a, now: e.at + 1000 });
  const row = sheets.find((x) => x.name === "Activity")!.rows.find((r) => String(r).includes("Lent spare cash"))!;
  assert.ok(row.includes(100) && row.includes("The owners, on Fisc's proposal"), String(row));
  const m = movementOf({ at: e.at, delta: -1_000_000_000n, peer: BLEND, tx: "tx5" }, new Map([["tx5", [e]]]), "GOWNER", (a: string) => a);
  assert.match(m.by, /owners.*risk proof/);
});

test("a change to the risk check is described in words", () => {
  assert.match(describeEvent(ev("risk", [], [50, 12]), s).what, /at most 0.5%.*12-step/);
});
