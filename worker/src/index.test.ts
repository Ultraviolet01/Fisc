import { test } from "node:test";
import assert from "node:assert/strict";
import { fmt, hookSecret, sha256hex } from "./index.ts";

test("amounts and the derived webhook secret", async () => {
  assert.equal(fmt(24_000_000n), "2.4");
  assert.equal(fmt(113_950_000_000n), "11395");
  const s = await hookSecret("123:abc");
  assert.match(s, /^[0-9a-f]{48}$/);
  assert.notEqual(s, await hookSecret("123:abd"));
  assert.equal(await sha256hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});
