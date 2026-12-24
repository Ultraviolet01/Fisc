import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { groupCompanies, groupOf, MAX_NAME, savingsName } from "./pairs.ts";
import { BLEND_USDC as B, CIRCLE_USDC as C } from "./savings.ts";

const co = (vault: string, name: string) => ({ vault, name });
test("a savings vault is shown inside the company it is named after", () => {
  const g = groupCompanies([co("2", "acme savings"), co("1", "Acme"), co("3", "Other")], { 1: C, 2: B, 3: C });
  assert.deepEqual(g.map((x) => [x.name, x.main.vault, x.savings?.vault]), [["Acme", "1", "2"], ["Other", "3", undefined]]);
  assert.equal(groupOf(g, "2")?.main.vault, "1");
  assert.equal(groupOf(g, null), undefined);
});
test("nothing is folded on the name alone: the tokens must match, and be known", () => {
  const list = [co("1", "Acme"), co("2", "Acme Savings")];
  for (const t of [{}, { 1: C, 2: C }, { 1: B, 2: B }, { 2: B }] as Record<string, string>[]) assert.equal(groupCompanies(list, t).length, 2);
});
test("no vault is lost: a second savings vault, or one with no company, stays listed", () => {
  const g = groupCompanies([co("1", "Acme"), co("2", "Acme Savings"), co("3", "Acme Savings"), co("4", "Zed Savings")], { 1: C, 2: B, 3: B, 4: B });
  assert.deepEqual(g.map((x) => x.main.vault), ["1", "3", "4"]);
});
test("a long company name still makes a savings name the register takes", () => {
  assert.ok(readFileSync(new URL("../../contracts/profile/src/lib.rs", import.meta.url), "utf8").includes(`MAX_NAME: u32 = ${MAX_NAME}`));
  const n = "x".repeat(MAX_NAME);
  assert.equal(savingsName(n).length, MAX_NAME);
  assert.equal(groupCompanies([co("1", n), co("2", savingsName(n))], { 1: C, 2: B }).length, 1);
});
