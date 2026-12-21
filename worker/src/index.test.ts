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

import { dispatchRound } from "./index.ts";
test("cron starts agent.yml on GitHub, and skips without a token", async () => {
  const env = { GH_DISPATCH_TOKEN: "t" } as any;
  let seen: any;
  const f = (async (u: string, i: any) => { seen = { u, i }; return new Response(null, { status: 204 }); }) as any;
  assert.equal(await dispatchRound(env, f), "dispatched");
  assert.match(seen.u, /Ultraviolet01\/Fisc\/actions\/workflows\/agent\.yml\/dispatches$/);
  assert.equal(JSON.parse(seen.i.body).ref, "main");
  assert.equal(await dispatchRound({} as any, f), "skipped: no GH_DISPATCH_TOKEN");
});

import { chatVault, vaultChat, forVault } from "./index.ts";
const kv = (init: Record<string, string> = {}) => {
  const m = new Map(Object.entries(init));
  return { get: async (k: string) => m.get(k) ?? null, put: async (k: string, v: string) => void m.set(k, v), delete: async (k: string) => void m.delete(k) } as any;
};
test("each chat follows its own vault; the main vault keeps its old link", async () => {
  const env = { FISC_VAULT: "MAIN", LENDING_VAULT: "LEND", FISC: kv({ chat: "100", "chat:200": "FOUNDER", "vault:FOUNDER": "200" }) } as any;
  assert.equal(await chatVault(env, "100"), "MAIN");
  assert.equal(await chatVault(env, "200"), "FOUNDER");
  assert.equal(await chatVault(env, "300"), null);
  assert.equal(await vaultChat(env, undefined), "100");
  assert.equal(await vaultChat(env, "MAIN"), "100");
  assert.equal(await vaultChat(env, "FOUNDER"), "200");
  assert.equal(await vaultChat(env, "STRANGER"), null);
  assert.equal(forVault(env, "FOUNDER").LENDING_VAULT, undefined);
  assert.equal(forVault(env, "MAIN").LENDING_VAULT, "LEND");
});
