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
