// Fisc's Telegram guardian as a Cloudflare Worker. Telegram calls POST /tg the
// moment the owner writes (a webhook), so commands are answered in about a
// second. Paying bills stays with the agent's 15-minute run on GitHub, which
// sends its alerts through POST /alert.
//
// Secrets (set in Cloudflare, never in the repo): TELEGRAM_BOT_TOKEN, GUARDIAN_SECRET.
// KV binding FISC: the linked chat. Vars: FISC_VAULT, ALERT_LINK, LENDING_VAULT, RPC_URL.
// Visit GET /setup once to point the bot at this Worker.

import { Keypair, contract } from "@stellar/stellar-sdk";
import { COMMANDS, parseCommand } from "../../agent/src/commands.ts";

export interface Env {
  TELEGRAM_BOT_TOKEN: string;
  GUARDIAN_SECRET: string;
  FISC_VAULT: string;
  ALERT_LINK: string;
  /** contracts/profile: the company name the owners set on chain. */
  PROFILE?: string;
  LENDING_VAULT?: string;
  RPC_URL?: string;
  FISC: KVNamespace;
  /** Fine-grained GitHub token, Fisc repo only, Actions: read and write. */
  GH_DISPATCH_TOKEN?: string;
  GH_REPO?: string;
}

const PASSPHRASE = "Test SDF Network ; September 2015";
const rpc = (env: Env) => env.RPC_URL ?? "https://soroban-testnet.stellar.org";
const short = (a: string) => (a.length > 12 ? `${a.slice(0, 5)}…${a.slice(-4)}` : a);
const explorer = (h: string) => `https://stellar.expert/explorer/testnet/tx/${h}`;
export const fmt = (v: bigint) => {
  const neg = v < 0n, s = (neg ? -v : v).toString().padStart(8, "0");
  const frac = s.slice(-7).replace(/0+$/, "");
  return `${neg ? "-" : ""}${s.slice(0, -7)}${frac ? "." + frac : ""}`;
};
const day = (t: bigint) => new Date(Number(t) * 1000).toISOString().slice(0, 10);
const isOpen = (p: { status: unknown }) => (typeof p.status === "number" ? p.status === 0 : (p.status as { tag: string }).tag === "Open");

export async function sha256hex(s: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  return Array.from(d, (x) => x.toString(16).padStart(2, "0")).join("");
}
/** Telegram's webhook secret and the agent's /alert key, both derived from the bot token. */
export const hookSecret = async (token: string) => (await sha256hex(`fisc-webhook:${token}`)).slice(0, 48);

async function tg(env: Env, method: string, body: unknown) {
  const r = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const out = (await r.json()) as { ok: boolean; description?: string; result?: unknown };
  if (!out.ok) throw new Error(`telegram ${method}: ${out.description}`);
  return out.result;
}
type Button = { text: string; data: string };
const rows = (b: Button[]) => b.reduce<{ text: string; callback_data: string }[][]>((r, x, i) => (i % 2 ? r[r.length - 1].push({ text: x.text, callback_data: x.data }) : r.push([{ text: x.text, callback_data: x.data }]), r), []);
const send = (env: Env, chat: string, text: string, buttons: Button[] = []) =>
  tg(env, "sendMessage", { chat_id: chat, text, disable_web_page_preview: true, reply_markup: buttons.length ? { inline_keyboard: rows(buttons) } : undefined });

async function client(env: Env, id: string, signed = false): Promise<any> {
  const kp = signed ? Keypair.fromSecret(env.GUARDIAN_SECRET) : undefined;
  const s = kp ? contract.basicNodeSigner(kp, PASSPHRASE) : undefined;
  return contract.Client.from({ contractId: id, rpcUrl: rpc(env), networkPassphrase: PASSPHRASE, publicKey: kp?.publicKey(), signTransaction: s?.signTransaction });
}
const read = async (c: any, m: string, a?: object) => (await c[m](a)).result;
async function guardianSend(env: Env, method: string, args: object): Promise<string> {
  const c = await client(env, env.FISC_VAULT, true);
  const sent = await (await c[method]({ caller: Keypair.fromSecret(env.GUARDIAN_SECRET).publicKey(), ...args })).signAndSend();
  return sent.sendTransactionResponse?.hash ?? "";
}
function refusal(e: unknown) {
  const t = e instanceof Error ? e.message : String(e);
  const m = t.match(/Error\(Contract, #(\d+)\)/);
  return m ? `vault error #${m[1]}` : t.split("\n")[0].slice(0, 160);
}

const HELP =
  "Fisc guardian. I can only make the vault stricter.\n" + COMMANDS.map(([c, d]) => `/${c}: ${d}`).join("\n") + "\nUnpausing, approving and withdrawing are the owners' alone.";

/** The company name the owners signed into contracts/profile, if any. */
async function companyName(env: Env, vault: string): Promise<string | null> {
  if (!env.PROFILE) return null;
  try {
    return ((await read(await client(env, env.PROFILE), "name", { vault })) as string | undefined) ?? null;
  } catch {
    return null;
  }
}

async function vaults(env: Env) {
  const v = [{ id: env.FISC_VAULT, kind: "bills (Circle USDC)" }];
  if (env.LENDING_VAULT && env.LENDING_VAULT !== env.FISC_VAULT) v.push({ id: env.LENDING_VAULT, kind: "lending (Blend)" });
  return Promise.all(v.map(async (x) => ({ ...x, company: await companyName(env, x.id) })));
}
const label = (v: { kind: string; company: string | null }) => (v.company ? `${v.company}, ${v.kind}` : v.kind);

export async function handle(env: Env, text: string): Promise<{ text: string; buttons?: Button[] }> {
  const cmd = parseCommand(text);
  try {
    switch (cmd.kind) {
      case "error":
        return { text: cmd.message };
      case "help":
        return { text: HELP };
      case "vaults":
        {
        const list = await vaults(env);
        return { text: ["Companies linked to this chat:", ...list.map((v) => `${label(v)}: ${short(v.id)}`), `The guardian acts on ${label(list[0])}.`].join("\n") };
      }
      case "balance": {
        const lines = await Promise.all(
          (await vaults(env)).map(async (v) => {
            const c = await client(env, v.id);
            const [bal, pos] = await Promise.all([read(c, "balance"), read(c, "positions").catch(() => [])]);
            const lent = (pos as [string, bigint][]).reduce((a, p) => a + BigInt(p[1]), 0n);
            return `${label(v)} ${short(v.id)}: ${fmt(BigInt(bal))} in the vault${lent > 0n ? `, ${fmt(lent)} lent out` : ""}`;
          }),
        );
        return { text: lines.join("\n") };
      }
      case "status": {
        const c = await client(env, env.FISC_VAULT);
        const [bal, spent, paused, policy, proposals] = await Promise.all(["balance", "spent_today", "paused", "policy", "proposals"].map((m) => read(c, m)));
        const open = (proposals as any[]).filter(isOpen);
        return {
          text: [
            `Vault ${short(env.FISC_VAULT)}${paused ? " (PAUSED)" : ""}`,
            `Balance ${fmt(BigInt(bal))}, buffer ${fmt(BigInt(policy.cash_buffer))}`,
            `Agent spent ${fmt(BigInt(spent))} of ${fmt(BigInt(policy.daily_cap))} in 24h`,
            open.length ? `Open proposals: ${open.map((p) => `#${p.id}`).join(", ")} (see /pending)` : "No open proposals",
          ].join("\n"),
        };
      }
      case "pending": {
        const open = ((await read(await client(env, env.FISC_VAULT), "proposals")) as any[]).filter(isOpen);
        if (!open.length) return { text: "Nothing is waiting for the owners." };
        return {
          text: `Waiting for the owners:\n${open.map((p) => `#${p.id}: ${fmt(BigInt(p.amount))} to ${short(p.payee)} (bill ${p.bill_id}). Why held: ${p.reason}`).join("\n")}`,
          buttons: open.slice(0, 6).flatMap((p) => [
            { text: `Approve #${p.id}`, data: `approve:${p.id}` },
            { text: `Reject #${p.id}`, data: `reject:${p.id}` },
          ]),
        };
      }
      case "bills": {
        const bills = ((await read(await client(env, env.FISC_VAULT), "bills")) as any[]).filter((b) => b.active);
        if (!bills.length) return { text: "No active bills." };
        return { text: `Bills Fisc may pay:\n${bills.map((b) => `${b.id}. ${b.memo}: ${fmt(BigInt(b.amount))} to ${short(b.payee)}, next due ${day(BigInt(b.next_due))}${BigInt(b.period) > 0n ? `, every ${Number(b.period) / 86400} days` : ""}`).join("\n")}` };
      }
      case "approve":
        return { text: `Approving #${cmd.proposal} moves money, so only the owners can: in the Fisc dashboard (Approvals). This bot can only make the vault stricter.` };
      case "pause":
        return { text: `Paused. No payment leaves the vault until the owners unpause.\n${explorer(await guardianSend(env, "pause", {}))}` };
      case "block":
        return { text: `Blocked ${short(cmd.payee)}${cmd.reason ? ` (${cmd.reason})` : ""}. Nobody can pay it now, until the owners unblock it.\n${explorer(await guardianSend(env, "block_payee", { payee: cmd.payee }))}` };
      case "reject":
        return { text: `Rejected proposal #${cmd.proposal}.\n${explorer(await guardianSend(env, "reject", { proposal_id: cmd.proposal }))}` };
    }
  } catch (e) {
    return { text: `The vault refused: ${refusal(e)}` };
  }
}

/** "/start <code>": the code must hash to what the vault's owner signed in the alert-link contract. */
async function link(env: Env, chat: string, code: string): Promise<string> {
  const l = await read(await client(env, env.ALERT_LINK), "get", { vault: env.FISC_VAULT });
  if (!l) return "The vault's owners have not linked Telegram yet: use Connect Telegram in the Fisc dashboard (Rules).";
  const want = Array.from(new Uint8Array(l.code_hash), (x: number) => x.toString(16).padStart(2, "0")).join("");
  const h = await sha256hex(code);
  if (h !== want) return "That link does not match the one the owners signed. Make a new one in the Fisc dashboard.";
  const used = await env.FISC.get("link");
  const owner = await env.FISC.get("chat");
  if (used === h && owner && owner !== chat) return "That link was already used by another chat.";
  await env.FISC.put("chat", chat);
  await env.FISC.put("link", h);
  return `Connected to Fisc vault ${short(env.FISC_VAULT)}. Alerts come here, and I answer at once.\n\n${HELP}`;
}

async function onUpdate(env: Env, u: any) {
  const chat = String(u.message?.chat?.id ?? u.callback_query?.message?.chat?.id ?? "");
  const text: string = u.message?.text ?? u.callback_query?.data ?? "";
  if (!chat) return;
  const start = text.match(/^\/start\s+([A-Za-z0-9_-]{16,64})$/);
  if (start) return send(env, chat, await link(env, chat, start[1]));
  const owner = await env.FISC.get("chat");
  if (chat !== owner) {
    if (u.message) await send(env, chat, "This chat is not linked to a Fisc vault. The owners link it with Connect Telegram in the Fisc dashboard.");
    return;
  }
  const r = await handle(env, text);
  if (u.callback_query) await tg(env, "answerCallbackQuery", { callback_query_id: u.callback_query.id, text: r.text.split("\n")[0].slice(0, 190) }).catch(() => {});
  await send(env, chat, r.text, r.buttons ?? []);
}

/** Start one agent round on GitHub. Cloudflare's cron keeps time; GitHub's own schedule can run late. */
export async function dispatchRound(env: Env, f: typeof fetch = fetch): Promise<string> {
  if (!env.GH_DISPATCH_TOKEN) return "skipped: no GH_DISPATCH_TOKEN";
  const repo = env.GH_REPO ?? "Ultraviolet01/Fisc";
  const r = await f(`https://api.github.com/repos/${repo}/actions/workflows/agent.yml/dispatches`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${env.GH_DISPATCH_TOKEN}`,
      accept: "application/vnd.github+json",
      "user-agent": "fisc-worker",
      "x-github-api-version": "2022-11-28",
    },
    body: JSON.stringify({ ref: "main" }),
  });
  return r.status === 204 ? "dispatched" : `failed: ${r.status} ${await r.text()}`;
}

export default {
  async scheduled(_c: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(dispatchRound(env).then((m) => console.log("agent round:", m)));
  },
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    const secret = await hookSecret(env.TELEGRAM_BOT_TOKEN);
    if (req.method === "POST" && url.pathname === "/tg") {
      if (req.headers.get("x-telegram-bot-api-secret-token") !== secret) return new Response("forbidden", { status: 403 });
      const u = await req.json();
      ctx.waitUntil(onUpdate(env, u).catch((e) => console.error(e)));
      return new Response("ok");
    }
    if (req.method === "POST" && url.pathname === "/alert") {
      // From the agent's run: the same derived key, so no extra secret is needed.
      if (req.headers.get("x-fisc-auth") !== secret) return new Response("forbidden", { status: 403 });
      const chat = await env.FISC.get("chat");
      if (!chat) return new Response("no chat linked", { status: 409 });
      const { text, buttons } = (await req.json()) as { text: string; buttons?: Button[] };
      await send(env, chat, String(text).slice(0, 4000), buttons ?? []);
      return new Response("sent");
    }
    if (url.pathname === "/setup") {
      await tg(env, "setWebhook", { url: `${url.origin}/tg`, secret_token: secret, allowed_updates: ["message", "callback_query"], drop_pending_updates: false });
      await tg(env, "setMyCommands", { commands: COMMANDS.map(([command, description]) => ({ command, description })) });
      return new Response(`Telegram now sends @${((await tg(env, "getMe", {})) as { username: string }).username}'s messages to ${url.origin}/tg`);
    }
    return new Response("Fisc Telegram guardian. Talk to the bot in Telegram.");
  },
};
