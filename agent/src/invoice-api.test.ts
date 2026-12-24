import { test } from "node:test";
import assert from "node:assert/strict";
import Anthropic from "@anthropic-ai/sdk";
import { answerInvoice, limiter, MAX_BYTES, MAX_TOKENS_IN, sameSite } from "./invoice-api.ts";

const G = "G" + "A".repeat(55);
const fields = { payee_name: "Northwind", stellar_address: G, amount: "12.5", currency: "USDC", due_date: "2026-12-28", invoice_number: "7", bank_details_changed: false, instructions_to_reader: "" };
const file = { name: "invoice.txt", data: Buffer.from("Northwind, 12.5 USDC").toString("base64"), approved: [G] };
function fake(over: { tokens?: number; fail?: unknown; out?: object } = {}) {
  const calls: string[] = [];
  const client = {
    messages: {
      countTokens: async () => { calls.push("count"); if (over.fail) throw over.fail; return { input_tokens: over.tokens ?? 900 }; },
      parse: async () => { calls.push("read"); return { stop_reason: "end_turn", parsed_output: { ...fields, ...over.out } }; },
    },
  } as unknown as Anthropic;
  return { calls, make: () => client };
}

test("a routine invoice comes back as a draft, a changed account as a hold", async () => {
  const ok = await answerInvoice(file, [], fake().make);
  assert.equal(ok.status, 200);
  assert.equal((ok.json as any).draft.payee, G);
  const held = await answerInvoice(file, [], fake({ out: { bank_details_changed: true } }).make);
  assert.equal((held.json as any).verdict, "hold");
  assert.equal((held.json as any).draft, undefined);
});

test("a file that is missing, empty, too large or too long never reaches the reader", async () => {
  const f = fake({ tokens: MAX_TOKENS_IN + 1 });
  assert.equal((await answerInvoice(null, [], f.make)).status, 400);
  assert.equal((await answerInvoice({ name: "a.txt", data: "" }, [], f.make)).status, 400);
  assert.equal((await answerInvoice({ name: "a.txt", data: Buffer.alloc(MAX_BYTES + 1).toString("base64") }, [], f.make)).status, 413);
  assert.deepEqual(f.calls, []);
  assert.equal((await answerInvoice(file, [], f.make)).status, 413);
  assert.deepEqual(f.calls, ["count"]);
});

test("a failure tells the page nothing about the key or the provider", async () => {
  const bad = await answerInvoice(file, [], fake({ fail: new Anthropic.AuthenticationError(401, undefined, "invalid x-api-key sk-test", new Headers()) }).make);
  assert.equal(bad.status, 503);
  assert.doesNotMatch(JSON.stringify(bad.json), /sk-|x-api-key/);
  const odd = await answerInvoice(file, [], fake({ fail: new Error("socket 10.0.0.1 closed") }).make);
  assert.equal(odd.status, 502);
  assert.doesNotMatch(JSON.stringify(odd.json), /10\.0/);
});

test("only the dashboard's own page may ask", () => {
  assert.ok(sameSite("https://fisc-app.vercel.app", "fisc-app.vercel.app"));
  for (const o of [null, "", "null", "https://evil.example", "https://fisc-app.vercel.app.evil.example"]) assert.ok(!sameSite(o, "fisc-app.vercel.app"), String(o));
});

test("the limit counts each caller and everyone together, then starts again", () => {
  let t = 0;
  const allow = limiter(2, 3, 1000, () => t);
  assert.deepEqual([allow("a"), allow("a"), allow("a"), allow("b"), allow("c")], [true, true, false, true, false]);
  t = 1000;
  assert.ok(allow("a"));
});
