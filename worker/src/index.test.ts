import { test } from "node:test";
import assert from "node:assert/strict";
import { rows, investLine, investWaiting, pendingButtons, fmt, hookSecret, sameSecret, sha256hex } from "./index.ts";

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

import { aim, chatVaults, MAX_COMPANIES, parts, tag, tagged, unlink, vaultChat } from "./index.ts";
const kv = (init: Record<string, string> = {}) => {
  const m = new Map(Object.entries(init));
  return {
    get: async (k: string) => m.get(k) ?? null,
    put: async (k: string, v: string) => void m.set(k, v),
    delete: async (k: string) => void m.delete(k),
    list: async ({ prefix }: { prefix: string }) => ({ keys: [...m.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })) }),
  } as any;
};
test("a chat follows several companies, and keeps the one linked the old way", async () => {
  const env = { FISC_VAULT: "MAIN", FISC: kv({ chat: "100", "chat:200": "OLD", "vault:OLD": "200", "in:200:NEW": "1", "vault:NEW": "200", "in:200:MOVED": "1", "vault:MOVED": "300", "in:2001:OTHER": "1" }) } as any;
  assert.deepEqual(await chatVaults(env, "100"), ["MAIN"]);
  assert.deepEqual(await chatVaults(env, "200"), ["OLD", "NEW"]); // MOVED belongs to chat 300 now
  assert.deepEqual(await chatVaults(env, "400"), []);
  assert.equal(await vaultChat(env, undefined), "100");
  assert.equal(await vaultChat(env, "STRANGER"), null);
  await unlink(env, "200", "OLD");
  assert.deepEqual(await chatVaults(env, "200"), ["NEW"]);
  await unlink(env, "100", "MAIN");
  assert.deepEqual(await chatVaults(env, "100"), []);
  assert.equal(await vaultChat(env, undefined), null); // and its alerts stop
  assert.equal(MAX_COMPANIES, 10);
});

const A = "C" + "A".repeat(50) + "FELIX", B = "C" + "A".repeat(50) + "ORBIT", G = "G" + "A".repeat(55);
test("a button acts on its own company, and is never guessed", () => {
  assert.deepEqual(aim(`reject:3@${tag(B)}`, true, [A, B]), { text: "reject:3", vault: B });
  assert.deepEqual(aim(`b:${G}@${tag(A)}`, true, [A, B]), { text: `block:${G}`, vault: A });
  assert.match(aim("reject:3", true, [A, B]).error!, /before this chat followed several/);
  assert.equal(aim("reject:3", true, [A]).vault, A); // one company: an old button still works
  assert.match(aim(`pause@${tag(B)}`, true, [A]).error!, /no longer linked/);
  assert.equal(aim("/pause", false, [A, B]).vault, null); // typed with several: must be asked
  assert.equal(aim("/pause@Fiscx_bot", false, [A]).vault, A);
});
test("alert buttons carry the company and fit Telegram's 64 bytes", () => {
  const out = tagged([{ text: "Reject", data: "reject:12" }, { text: "Block", data: `block:${G}` }, { text: "Inv", data: "rejectinv:2" }], A);
  assert.deepEqual(out.map((b) => b.data), ["reject:12@FELIX", `b:${G}@FELIX`, "rejectinv:2@FELIX"]);
  assert.ok(out.every((b) => b.data.length <= 64));
});
test("with several companies, stopping something asks which one first", async () => {
  const env = {} as any;
  for (const [c, d] of [["/pause", "pause"], ["/reject 3", "reject:3"], ["/rejectinv 2", "rejectinv:2"], [`/block ${G}`, `b:${G}`], ["/unlink", "unlink"]]) {
    const r = await handle(env, c, [A, B]);
    assert.deepEqual(r.buttons!.map((b) => b.data), [`${d}@FELIX`, `${d}@ORBIT`], c);
    assert.ok(r.buttons!.every((b) => b.data.length <= 64));
  }
  const gone: string[] = [];
  await handle(env, "/unlink", [A, B], { unlink: async (v) => void gone.push(v) });
  assert.deepEqual(gone, []);
  await handle(env, `unlink@${tag(B)}`, [A, B], { button: true, unlink: async (v) => void gone.push(v) });
  assert.deepEqual(gone, [B]);
});
test("long answers are cut between lines", () => {
  const text = Array.from({ length: 300 }, (_, i) => `line ${i} ${"x".repeat(20)}`).join("\n");
  const p = parts(text);
  assert.ok(p.length > 1 && p.every((x) => x.length <= 4000));
  assert.equal(p.join("\n"), text);
  assert.deepEqual(parts("a\n\nb"), ["a\n\nb"]);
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
  const help = await handle(env, "/help", ["V"]);
  assert.match(help.text, /\/reject <n>: reject a waiting payment/);
  assert.match(help.text, /\/rejectinv <n>: reject a proposed investment/);
  assert.match(help.text, /\/block G… reason: block a payee for good/);
  assert.match((await handle(env, "/reject x", ["V"])).text, /usage: \/reject <proposal number>/);
  assert.match((await handle(env, "/rejectinv 0", ["V"])).text, /usage: \/rejectinv <investment number>/);
  assert.match((await handle(env, "/block nobody", ["V"])).text, /usage: \/block G/);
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

test("waiting payments get short buttons; the company is named only when a number is shared", () => {
  const text = (w: Parameters<typeof pendingButtons>[0]) => pendingButtons(w).map((b) => b.text);
  assert.deepEqual(text([{ vault: A, name: "Orbit Studio", ids: [3] }, { vault: B, name: "Feliex", ids: [] }]), ["Approve #3", "Reject #3"]);
  const both = [{ vault: A, name: "Orbit Studio", ids: [3, 4] }, { vault: B, name: "Feliex", ids: [3] }];
  assert.deepEqual(text(both), ["Approve #3 Orbit Studio", "Reject #3 Orbit Studio", "Approve #4", "Reject #4", "Approve #3 Feliex", "Reject #3 Feliex"]);
  // Whatever the text says, every button is tied to its own company.
  assert.deepEqual(pendingButtons(both).map((b) => b.data.split("@")[1]), [A, A, A, A, B, B].map((v) => v.slice(-5)));
});

test("a waiting investment is shown with its deadline and a Reject button, and dropped once it lapses", () => {
  const p = { id: 7, amount: 4_000_000_000n, at: 1_798_142_400n, prices_at: 1_798_142_400n, status: 0 }, t = 1_798_142_400;
  assert.ok(investWaiting(p, t + 7199));
  assert.ok(!investWaiting(p, t + 7200));
  assert.ok(!investWaiting({ ...p, status: 2 }, t));
  assert.ok(!investWaiting(undefined, t));
  assert.match(investLine(p), /^Investment #7: 400 of spare cash .* until \d\d:\d\d UTC\.$/);
  const [how, b, ...more] = pendingButtons([{ vault: B, name: "Feliex Savings", ids: [], invest: 7 }]);
  assert.deepEqual(how, { text: "Approve investment #7", data: "approveinv:7@ORBIT" });
  assert.deepEqual([b, more.length], [{ text: "Reject investment #7", data: "rejectinv:7@ORBIT" }, 0]);
  assert.deepEqual(aim(b.data, true, [A, B]), { text: "rejectinv:7", vault: B });
});

import { howToApprove, parseCommand } from "../../agent/src/commands.ts";
test("the Approve button never approves: it says so first, then where to, and warns about a fake", () => {
  assert.deepEqual(parseCommand("approveinv:7"), { kind: "approveinv", proposal: 7 });
  const fake = howToApprove({ what: "Payment #3", company: "Orbit Studio", reason: "lookalike" });
  assert.match(fake, /^⚠️ Not approved\. This one looks like a fake\./);
  assert.match(howToApprove({ what: "Payment #2", reason: "overcap" }), /^Not approved yet/);
  assert.doesNotMatch(howToApprove({ what: "Payment #2", reason: "overcap" }), /fake/);
  assert.match(howToApprove({ what: "Payment #1", closed: true }), /no longer waiting/);
});

test("a long button gets its own row, so a phone does not cut it", () => {
  const b = (text: string) => ({ text, data: "x" });
  const shape = rows([b("Approve #3"), b("Reject #3"), b("Approve investment #7"), b("Reject investment #7"), b("Reject #4")]).map((r) => r.length);
  assert.deepEqual(shape, [2, 1, 1, 1]);
});
