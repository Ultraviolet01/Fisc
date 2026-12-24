import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import Anthropic from "@anthropic-ai/sdk";
import { claudeReviewer, defaultReviewer, reviewed, type Reviewer } from "./review.ts";
import type { Decision } from "./guard.ts";

const bill = { id: 1, payee: "G" + "A".repeat(55), amount: 100n, memo: "hosting" };
const says = (verdict: "pay" | "hold"): Reviewer => ({ review: async () => ({ verdict, reason: "because" }) });
const broken: Reviewer = { review: async () => { throw new Error("network down"); } };
const pay: Decision = { action: "pay", reason: "inside every rule" };

test("the review can hold a payment", async () => {
  const d = await reviewed(pay, bill, [], [], says("hold"));
  assert.equal(d.action, "propose");
});

test("the review approving keeps the payment", async () => {
  assert.equal((await reviewed(pay, bill, [], [], says("pay"))).action, "pay");
});

test("the review can never loosen a proposal or a refusal", async () => {
  const prop: Decision = { action: "propose", reason: "newpayee", detail: "x" };
  const skip: Decision = { action: "skip", reason: "PayeeBlocked" };
  assert.deepEqual(await reviewed(prop, bill, [], [], says("pay")), prop);
  assert.deepEqual(await reviewed(skip, bill, [], [], says("pay")), skip);
});

test("a failed review fails closed", async () => {
  const d = await reviewed(pay, bill, [], [], broken);
  assert.equal(d.action, "propose");
  assert.match((d as { detail: string }).detail, /could not run/);
});

/** The real client and reviewer, with Claude's answer (or lack of one) faked at the network. */
const answer = (fetch: (url?: unknown, init?: RequestInit) => Promise<Response>, timeout = 5_000) => claudeReviewer(new Anthropic({ apiKey: "test", maxRetries: 0, timeout, fetch: fetch as never }));
const message = (text: string, stop_reason = "end_turn") => async () =>
  Response.json({ id: "m", type: "message", role: "assistant", model: "claude-haiku-5-5", content: text ? [{ type: "text", text }] : [], stop_reason, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } });

test("only a clear pay from Claude lets a payment through; every failure holds it", async () => {
  const through = async (r: Reviewer) => (await reviewed(pay, bill, [], [100n], r)).action;
  assert.equal(await through(answer(message('{"verdict":"pay","reason":"routine"}'))), "pay");
  const held: Record<string, Reviewer> = {
    "Claude holds": answer(message('{"verdict":"hold","reason":"odd"}')),
    "key refused": answer(async () => Response.json({ type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }, { status: 401 })),
    "rate limited": answer(async () => Response.json({ type: "error", error: { type: "rate_limit_error", message: "slow down" } }, { status: 429 })),
    "server error": answer(async () => new Response("oops", { status: 500 })),
    "no connection": answer(async () => { throw new Error("ECONNREFUSED"); }),
    "no answer in time": answer((_, init) => new Promise((_ok, no) => {
      const open = setTimeout(() => no(new Error("the client never gave up")), 4_000); // an open connection, until the client aborts it
      init!.signal!.addEventListener("abort", () => { clearTimeout(open); no(new DOMException("aborted", "AbortError")); });
    }), 50),
    "not JSON": answer(message("Sure, pay it!")),
    "cut short": answer(message('{"verdict":"pa', "max_tokens")),
    "unknown verdict": answer(message('{"verdict":"approve","reason":"fine"}')),
    "verdict missing": answer(message('{"reason":"fine"}')),
    "empty answer": answer(message("")),
    "refusal": answer(message('{"verdict":"pay","reason":"x"}', "refusal")),
  };
  for (const [why, r] of Object.entries(held)) assert.equal(await through(r), "propose", why);
});

test("the scheduled agent requires the review: with no key it holds payments", async () => {
  const workflow = readFileSync(new URL("../../.github/workflows/agent.yml", import.meta.url), "utf8");
  assert.match(workflow, /^ +FISC_REVIEW: "on"$/m);
  const before = { ...process.env };
  try {
    for (const k of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"]) process.env[k] = ""; // a missing GitHub secret is an empty string
    process.env.ANTHROPIC_CONFIG_DIR = "/nonexistent"; // nor this machine's own sign-in
    process.env.FISC_REVIEW = "on";
    const r = defaultReviewer();
    assert.ok(r);
    assert.equal((await reviewed(pay, bill, [], [100n], r)).action, "propose");
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in before)) delete process.env[k];
    Object.assign(process.env, before);
  }
});

test("no reviewer configured leaves the decision unchanged", async () => {
  assert.deepEqual(await reviewed(pay, bill, [], [], undefined), pay);
});

test("Fisc uses only Claude Haiku", async () => {
  const { MODEL } = await import("./model.ts");
  assert.equal(MODEL, "claude-haiku-5-5");
});

test("Claude sees plain USDC amounts, not base units", async () => {
  const { reviewPrompt, usdc } = await import("./review.ts");
  assert.equal(usdc(12_400_000_000n), "1240");
  assert.equal(usdc(5_000_000n), "0.5");
  const p = reviewPrompt({ id: 1, payee: "G", amount: 12_400_000_000n, memo: "x" }, [], [12_400_000_000n]);
  assert.ok(p.includes('"amount_usdc":"1240"') && p.includes('["1240"]') && !p.includes("12400000000"));
});
