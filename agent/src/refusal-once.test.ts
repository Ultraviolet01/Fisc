import { test } from "node:test";
import assert from "node:assert/strict";
import { firstRefusal } from "./config.ts";

test("a refusal is reported once, and again only if something about it changes", () => {
  const s = { history: {} } as Parameters<typeof firstRefusal>[0];
  const k = "CVAULT/4/GLOOKALIKE/8000000/PayeeBlocked";
  assert.equal(firstRefusal(s, k), true);
  assert.equal(firstRefusal(s, k), false);
  assert.equal(firstRefusal(s, k), false);
  assert.equal(firstRefusal(s, "CVAULT/4/GLOOKALIKE/9000000/PayeeBlocked"), true); // amount changed
  for (let i = 0; i < 600; i++) firstRefusal(s, `k${i}`);
  assert.equal(s.refused!.length, 500);
});
