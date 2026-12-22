import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { preparedFor, prove, proverAvailable, readWindow } from "./risk.ts";
import { proveInvestment } from "./round.ts";

// The prover job writes proofs keyed by their exact input; the agent's job reads them.
const flat = Array.from({ length: 40 }, (_, i) => ({ ts: BigInt(1_000_000 + i * 300), price: 100_000_000_000_000n }));
const input = (w: typeof flat, amount: bigint) =>
  JSON.stringify({ points: w.map((p) => ({ ts: Number(p.ts), price: p.price.toString() })), amount: amount.toString(), limit_bps: 500, lag: 12 });
const key = (s: string) => createHash("sha256").update(s).digest("hex");
const proof = { image_id: "i", journal: "j", journal_digest: "d", var: "7", seal: "abcd", kind: "groth16" };

function withProofs(entries: Record<string, unknown>) {
  const f = join(mkdtempSync(join(tmpdir(), "fisc-proofs-")), "proofs.json");
  writeFileSync(f, JSON.stringify(entries));
  process.env.FISC_PROOFS = f;
}

test("the agent's job uses a prepared proof only for its exact window and amount", () => {
  withProofs({ [key(input(flat, 1_000n))]: proof });
  assert.ok(proverAvailable());
  assert.deepEqual(prove(flat, 1_000n, 500, 12), proof);
  assert.equal(preparedFor(flat, 2_000n, 500, 12), undefined);
  assert.throws(() => prove(flat, 2_000n, 500, 12), /no proof for this price window and amount/);
  const newer = [...flat.slice(1), { ts: flat.at(-1)!.ts + 300n, price: flat[0].price }];
  assert.throws(() => prove(newer, 1_000n, 500, 12), /no proof/);
  withProofs({});
  assert.equal(proverAvailable(), false); // nothing prepared: no investment this round
  delete process.env.FISC_PROOFS;
});

test("with a proof ready for the current window, the agent does not record a newer price over it", async () => {
  withProofs({ [key(input(flat, 1_000n))]: proof });
  const vault = { risk: async () => ({ prices: "P", limit_bps: 500, lag: 12 }) } as any;
  let recorded = 0;
  const now = () => Number(flat.at(-1)!.ts) + 900; // 15 minutes old: normally recorded first
  const r = await proveInvestment(vault, 1_000n, { readWindow: (async () => flat) as typeof readWindow, prove, proverAvailable, record: async () => { recorded++; }, now });
  assert.equal(recorded, 0);
  assert.deepEqual(r.proof, { var: 7n, seal: Buffer.from("abcd", "hex") });
  // No proof for this amount: record as before, so the next round's prover sees fresh prices.
  const r2 = await proveInvestment(vault, 3_000n, { readWindow: (async () => flat) as typeof readWindow, prove, proverAvailable, record: async () => { recorded++; }, now });
  assert.equal(recorded, 1);
  assert.match(r2.skip ?? "", /no proof|prover/i);
  delete process.env.FISC_PROOFS;
});

test("a window with a missing period is never proven", async () => {
  const { unevenAt } = await import("./risk.ts");
  assert.equal(unevenAt(flat), -1);
  const gapped = flat.filter((_, i) => i !== 20);
  assert.equal(unevenAt(gapped), 20);
  assert.equal(unevenAt([flat[0], flat[1], flat[1], flat[2]]), 2);
  let proved = 0;
  const vault = { risk: async () => ({ prices: "P", limit_bps: 500, lag: 12 }) } as any;
  const r = await proveInvestment(vault, 1_000n, {
    readWindow: (async () => gapped) as typeof readWindow,
    prove: (() => (proved++, { var: "0", seal: "ab" })) as any,
    proverAvailable: () => true,
    now: () => Number(gapped.at(-1)!.ts) + 60,
  });
  assert.match(r.skip ?? "", /not evenly spaced/);
  assert.equal(proved, 0);
});
