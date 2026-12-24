import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

// Types for Node are loaded for the tests, so the compiler accepts Buffer everywhere,
// but a browser has none: using it without the import stopped "Connect Telegram" cold.
test("every page file that uses Buffer imports it", () => {
  const src = new URL(".", import.meta.url);
  const files = (readdirSync(src, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f) && !f.endsWith(".test.ts"));
  assert.ok(files.length > 10);
  const bad = files.filter((f) => {
    const s = readFileSync(new URL(f.replace(/\\/g, "/"), src), "utf8");
    return /\bBuffer\.(from|alloc|concat)\b/.test(s) && !/import \{ Buffer \} from "buffer"/.test(s);
  });
  assert.deepEqual(bad, []);
});
