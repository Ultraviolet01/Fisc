import { test } from "node:test";
import assert from "node:assert/strict";
import { fmt, hookSecret, sameSecret, sha256hex } from "./index.ts";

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

import { handle, mayCommand } from "./index.ts";
test("only the person who linked the chat may command it, even in a group", async () => {
  const env = { FISC: kv({ "who:V": "42" }) } as any;
  assert.equal(await mayCommand(env, "-100", "V", "42"), true); // the linker, in a group
  assert.equal(await mayCommand(env, "-100", "V", "43"), false); // another group member
  assert.equal(await mayCommand(env, "-100", "V", ""), false); // no sender (a channel post)
  // A chat linked before the linker was recorded: only a private chat's own user.
  const old = { FISC: kv() } as any;
  assert.equal(await mayCommand(old, "42", "V", "42"), true);
  assert.equal(await mayCommand(old, "-100", "V", "42"), false);
});

test("commands that need no chain: help, unknown commands and bad arguments", async () => {
  const env = {} as any;
  const help = await handle(env, "/help");
  assert.match(help.text, /\/reject <n>: reject a waiting payment/);
  assert.match(help.text, /\/rejectinv <n>: reject a proposed investment/);
  assert.match(help.text, /\/block G… reason: block a payee for good/);
  assert.match((await handle(env, "/reject x")).text, /usage: \/reject <proposal number>/);
  assert.match((await handle(env, "/rejectinv 0")).text, /usage: \/rejectinv <investment number>/);
  assert.match((await handle(env, "/block nobody")).text, /usage: \/block G/);
});

import { linkRefusal } from "./index.ts";
test("a used link cannot be replayed by another member of the same group", () => {
  const base = { used: "H", code: "H", linkedChat: "-100", chat: "-100", who: "42" };
  assert.equal(linkRefusal({ ...base, from: "42" }), null); // the same person, relinking
  assert.match(linkRefusal({ ...base, from: "43" })!, /someone else/); // another member, same group
  assert.match(linkRefusal({ ...base, chat: "-200", from: "42" })!, /another chat/);
  assert.equal(linkRefusal({ ...base, code: "NEW", from: "43" }), null); // a fresh code the owners signed
  assert.equal(linkRefusal({ used: null, code: "H", linkedChat: null, chat: "1", who: null, from: "1" }), null);
});

test("secrets compare whole, and a missing or shorter one never matches", () => {
  assert.equal(sameSecret("abc123", "abc123"), true);
  assert.equal(sameSecret("abc124", "abc123"), false);
  assert.equal(sameSecret("abc12", "abc123"), false);
  assert.equal(sameSecret(null, "abc123"), false);
});
