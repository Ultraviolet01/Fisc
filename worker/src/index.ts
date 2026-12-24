// Fisc's Telegram guardian as a Cloudflare Worker. Telegram calls POST /tg the
// moment the owner writes (a webhook), so commands are answered in about a
// second. Paying bills stays with the agent's 15-minute run on GitHub, which
// sends its alerts through POST /alert.
//
// Secrets (set in Cloudflare, never in the repo): TELEGRAM_BOT_TOKEN, GUARDIAN_SECRET.
// KV binding FISC: in:<chat>:<vault> (a chat follows up to MAX_COMPANIES), vault:<vault> -> chat,
// who:<vault> -> the person who linked it, link:<vault> -> used code hash. chat:<chat> -> vault is
// how a chat's one company was stored before, and is still read.
// Vars: FISC_VAULT (the main vault), ALERT_LINK, PROFILE (names and the vault register), LENDING_VAULT, RPC_URL.
// To point the bot at this Worker (already done; only needed for a new bot token), visit
// GET /setup?key=<key>, where key = the first 48 hex characters of
// sha256("fisc-webhook:" + TELEGRAM_BOT_TOKEN). Without the key /setup is refused.

import { Address, Contract, Keypair, contract, rpc as stellarRpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import { COMMANDS, helpLine, howToApprove, parseCommand } from "../../agent/src/commands.ts";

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

const hexOf = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
export const sha256hex = async (s: string) => hexOf(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))));
/** Compare two secrets without stopping at the first differing character. */
export function sameSecret(a: string | null, b: string): boolean {
  if (a === null || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < b.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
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
/** Two short buttons share a row; one too long for half a phone's width gets its own, so it is not cut. */
export const rows = (buttons: Button[]) => {
  const out: { text: string; callback_data: string }[][] = [];
  let room = false;
  for (const b of buttons) {
    const x = { text: b.text, callback_data: b.data }, fits = b.text.length <= 18;
    if (fits && room) out[out.length - 1].push(x);
    else out.push([x]);
    room = fits && !room;
  }
  return out;
};
const send = (env: Env, chat: string, text: string, buttons: Button[] = []) =>
  tg(env, "sendMessage", { chat_id: chat, text, disable_web_page_preview: true, reply_markup: buttons.length ? { inline_keyboard: rows(buttons) } : undefined });
/** Telegram refuses messages over 4096 characters: cut between lines, the buttons under the last part. */
export function parts(text: string, max = 4000): string[] {
  const out: string[] = [];
  let cur = "";
  for (const l of text.split("\n").flatMap((x) => x.match(new RegExp(`.{1,${max}}`, "gsu")) ?? [""])) {
    if (cur && cur.length + l.length + 1 > max) out.push(cur), (cur = l);
    else cur = cur ? `${cur}\n${l}` : l;
  }
  return [...out, cur];
}

const specs = new Map<string, contract.Spec>();
/**
 * Clients for many contracts at once: one request for all their records and one per
 * different contract code, since a Worker may only make 50 requests per message.
 */
async function clients(env: Env, ids: string[], signed = false): Promise<any[]> {
  const server = new stellarRpc.Server(rpc(env));
  const kp = signed ? Keypair.fromSecret(env.GUARDIAN_SECRET) : undefined;
  const s = kp ? contract.basicNodeSigner(kp, PASSPHRASE) : undefined;
  const { entries } = await server.getLedgerEntries(...[...new Set(ids)].map((id) => new Contract(id).getFootprint()));
  const code = new Map<string, string>();
  for (const e of entries) {
    if (e.val.type !== "contractData" || e.val.contractData.val.type !== "scvContractInstance") continue;
    const x = e.val.contractData.val.instance.executable;
    if (x.type === "contractExecutableWasm") code.set(Address.fromScAddress(e.val.contractData.contract).toString(), hexOf(x.wasmHash.value));
  }
  const missing = [...new Set(code.values())].filter((h) => !specs.has(h));
  await Promise.all(missing.map(async (h) => specs.set(h, await contract.Spec.fromWasm(await server.getContractWasmByHash(h, "hex")))));
  return ids.map((id) => {
    const h = code.get(id);
    if (!h) throw new Error(`no contract at ${short(id)}`);
    return new contract.Client(specs.get(h)!, { contractId: id, rpcUrl: rpc(env), networkPassphrase: PASSPHRASE, publicKey: kp?.publicKey(), signTransaction: s?.signTransaction });
  });
}
const client = async (env: Env, id: string, signed = false) => (await clients(env, [id], signed))[0];
const read = async (c: any, m: string, a?: object) => (await c[m](a)).result;
async function guardianSend(env: Env, vault: string, method: string, args: object): Promise<string> {
  const c = await client(env, vault, true);
  const sent = await (await c[method]({ caller: Keypair.fromSecret(env.GUARDIAN_SECRET).publicKey(), ...args })).signAndSend();
  return sent.sendTransactionResponse?.hash ?? "";
}
function refusal(e: unknown) {
  const t = String((e as { message?: unknown })?.message ?? e);
  const m = t.match(/Error\(Contract, #(\d+)\)/);
  return m ? `vault error #${m[1]}` : t.split("\n")[0].slice(0, 160);
}

const HELP =
  "Fisc guardian. I can only make a vault stricter.\n" + COMMANDS.map(helpLine).join("\n") + "\nUnpausing, approving and withdrawing are the owners' alone.";

/** One stored value per vault, `Key::<kind>(vault)`, for any number of vaults in few requests. */
async function perVault(env: Env, contractId: string, kind: string, vaults: string[]): Promise<Map<string, any>> {
  const server = new stellarRpc.Server(rpc(env));
  const out = new Map<string, any>();
  for (let i = 0; i < vaults.length; i += 200) {
    const keys = vaults.slice(i, i + 200).map((v) =>
      xdr.LedgerKey.contractData(
        new xdr.LedgerKeyContractData({ contract: new Address(contractId).toScAddress(), key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(kind), new Address(v).toScVal()]), durability: xdr.ContractDataDurability.persistent }),
      ),
    );
    for (const e of (await server.getLedgerEntries(...keys)).entries) {
      if (e.val.type !== "contractData") continue;
      const { key, val } = e.val.contractData;
      out.set(scValToNative(key)[1], scValToNative(val));
    }
  }
  return out;
}
export type Investment = { id: number; amount: bigint; at: bigint; prices_at?: bigint; status: unknown };
/** Until when the owners may approve an investment: 2 hours from its proof's newest price (a day on the oldest vault code). */
export const investUntil = (p: Investment) => (p.prices_at !== undefined ? Number(p.prices_at) + 7200 : Number(p.at) + 86_400);
export const investWaiting = (p: Investment | undefined, now = Date.now() / 1000): p is Investment => !!p && isOpen(p) && now < investUntil(p);
export const investLine = (p: Investment) =>
  `Investment #${p.id}: ${fmt(BigInt(p.amount))} of spare cash to savings. The owners can approve it in the Fisc dashboard until ${new Date(investUntil(p) * 1000).toISOString().slice(11, 16)} UTC.`;

/** Each vault's investment still waiting for the owners: two requests, however many vaults. */
async function investments(env: Env, vaults: string[]): Promise<Map<string, Investment>> {
  const server = new stellarRpc.Server(rpc(env));
  const keys: xdr.LedgerKey[] = [];
  for (const e of (await server.getLedgerEntries(...vaults.map((v) => new Contract(v).getFootprint()))).entries) {
    if (e.val.type !== "contractData" || e.val.contractData.val.type !== "scvContractInstance") continue;
    for (const { key, val } of e.val.contractData.val.instance.storage ?? []) {
      const k = scValToNative(key);
      if (!Array.isArray(k) || k[0] !== "OpenInvest") continue;
      keys.push(xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({ contract: e.val.contractData.contract, key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Invest"), val]), durability: xdr.ContractDataDurability.persistent })));
    }
  }
  const out = new Map<string, Investment>();
  if (!keys.length) return out;
  for (const e of (await server.getLedgerEntries(...keys)).entries) {
    if (e.val.type !== "contractData") continue;
    const p = scValToNative(e.val.contractData.val) as Investment;
    if (investWaiting(p)) out.set(Address.fromScAddress(e.val.contractData.contract).toString(), p);
  }
  return out;
}

/** The company names the owners signed into contracts/profile. */
const names = async (env: Env, vaults: string[]): Promise<Map<string, string>> => (env.PROFILE ? perVault(env, env.PROFILE, "Name", vaults).catch(() => new Map()) : new Map());

/** How a button names its company: Telegram allows 64 bytes, and "b:<account>@" leaves five. */
export const tag = (vault: string) => vault.slice(-5);
/** An alert's buttons, tied to the company the alert is about. */
export const tagged = (buttons: Button[], vault: string): Button[] =>
  buttons.map((b) => (/^(approve|approveinv|reject|rejectinv):\d+$|^block:G[A-Z2-7]{55}$/.test(b.data) ? { ...b, data: `${b.data.replace(/^block:/, "b:")}@${tag(vault)}` } : b));

/**
 * Approve and Reject for each waiting payment and investment. The bot cannot approve: that button says where to. The number comes first, since a phone cuts long
 * buttons short; the company is named only when two have the same number waiting.
 */
export function pendingButtons(waiting: { vault: string; name: string; ids: number[]; invest?: number }[]): Button[] {
  const bills = waiting.flatMap(({ vault, name, ids }) =>
    ids.flatMap((id) => {
      const at = waiting.filter((w) => w.ids.includes(id)).length > 1 ? ` ${name.slice(0, 20)}` : "";
      return [
        { text: `Approve #${id}${at}`, data: `approve:${id}@${tag(vault)}` },
        { text: `Reject #${id}${at}`, data: `reject:${id}@${tag(vault)}` },
      ];
    }),
  );
  const invests = waiting.flatMap(({ vault, name, invest }) => {
    if (invest === undefined) return [];
    const at = waiting.filter((w) => w.invest === invest).length > 1 ? ` ${name.slice(0, 20)}` : "";
    return [
      { text: `Approve investment #${invest}${at}`, data: `approveinv:${invest}@${tag(vault)}` },
      { text: `Reject investment #${invest}${at}`, data: `rejectinv:${invest}@${tag(vault)}` },
    ];
  });
  return [...bills, ...invests];
}

/**
 * What a message or button means, and for which company. A button says its company.
 * One without it was sent when the chat followed one company: with several it could
 * mean any of them, so it is refused, never guessed.
 */
export function aim(text: string, button: boolean, linked: string[]): { text: string; vault: string | null; error?: string } {
  if (!button) return { text, vault: linked.length === 1 ? linked[0] : null };
  const [, data, t] = text.match(/^(.*?)(?:@([A-Z2-7]{5}))?$/s)!;
  const cmd = data.replace(/^b:/, "block:");
  if (!t) return linked.length === 1 ? { text: cmd, vault: linked[0] } : { text: cmd, vault: null, error: "That button is from before this chat followed several companies. Send /pending for new ones." };
  const hits = linked.filter((v) => tag(v) === t);
  return hits.length === 1 ? { text: cmd, vault: hits[0] } : { text: cmd, vault: null, error: "That company is no longer linked to this chat." };
}

/** Answer one message for the companies this person linked to this chat. */
export async function handle(env: Env, message: string, linked: string[], o: { button?: boolean; unlink?: (vault: string) => Promise<void> } = {}): Promise<{ text: string; buttons?: Button[] }> {
  const { text, vault, error } = aim(message, !!o.button, linked);
  if (error) return { text: error };
  const cmd = parseCommand(text);
  if (cmd.kind === "error") return { text: cmd.message };
  if (cmd.kind === "help") return { text: HELP };
  try {
    const name = await names(env, linked);
    // Two companies can carry one name: then the address tells them apart.
    const twins = (v: string) => linked.filter((x) => name.get(x) === name.get(v)).length > 1;
    const label = (v: string) => (!name.get(v) ? `Vault ${short(v)}` : twins(v) ? `${name.get(v)!.slice(0, 30)} …${v.slice(-4)}` : name.get(v)!);
    const asked = vault ? [vault] : linked;
    const many = asked.length > 1;
    const title = (v: string) => (linked.length > 1 ? `${label(v)}\n` : "");
    const which = (question: string, data: (v: string) => string) => ({ text: question, buttons: linked.map((v) => ({ text: label(v).slice(0, 40), data: `${data(v)}@${tag(v)}` })) });
    /** One answer per company; a company that cannot be read says so and hides no other. */
    const each = async (f: (c: any, v: string) => Promise<string>) => {
      const cs = await clients(env, asked);
      return (await Promise.all(asked.map((v, i) => f(cs[i], v).catch((e) => `${label(v)}: could not be read (${refusal(e)})`)))).join(many ? "\n\n" : "\n");
    };
    switch (cmd.kind) {
      case "approve": {
        const what = `Payment #${cmd.proposal}`;
        if (!vault) return { text: howToApprove({ what }) };
        const all = await client(env, vault).then((c) => read(c, "proposals")).catch(() => null) as any[] | null;
        const p = all?.find((x) => Number(x.id) === cmd.proposal);
        return { text: howToApprove({ what: p ? `${what} (${fmt(BigInt(p.amount))} to ${short(p.payee)})` : what, company: label(vault), reason: p?.reason, closed: p && !isOpen(p) }) };
      }
      case "approveinv": {
        const what = `Investment #${cmd.proposal}`;
        if (!vault) return { text: howToApprove({ what }) };
        const lend = await investments(env, [vault]).catch(() => null);
        const p = lend?.get(vault);
        return { text: howToApprove({ what, company: label(vault), closed: lend !== null && p?.id !== cmd.proposal }) };
      }
      case "vaults":
        return { text: [`Companies linked to this chat (${linked.length} of ${MAX_COMPANIES}):`, ...linked.map((v) => `${label(v)}: ${short(v)}`), "To add one, use Connect Telegram in its Rules on the Fisc dashboard."].join("\n") };
      case "unlink":
        if (!o.button) return which("Stop following which company here? Its alerts will stop, and I can no longer pause it from this chat.", () => "unlink");
        if (!vault || !o.unlink) return { text: "That company is no longer linked to this chat." };
        await o.unlink(vault);
        return { text: `This chat no longer follows ${label(vault)}. To follow it again, use Connect Telegram in its Rules on the Fisc dashboard.` };
      case "balance": {
        const ids = asked.flatMap((v) => (v === env.FISC_VAULT && env.LENDING_VAULT && env.LENDING_VAULT !== v ? [v, env.LENDING_VAULT] : [v]));
        const cs = await clients(env, ids);
        const lines = await Promise.all(
          ids.map(async (v, i) => {
            const at = v === env.LENDING_VAULT ? `${label(env.FISC_VAULT)}, lending ${short(v)}` : `${label(v)} ${short(v)}`;
            try {
              const [bal, pos] = await Promise.all([read(cs[i], "balance"), read(cs[i], "positions").catch(() => [])]);
              const lent = (pos as [string, bigint][]).reduce((a, p) => a + BigInt(p[1]), 0n);
              return `${at}: ${fmt(BigInt(bal))} in the vault${lent > 0n ? `, ${fmt(lent)} lent out` : ""}`;
            } catch (e) {
              return `${at}: could not be read (${refusal(e)})`;
            }
          }),
        );
        return { text: lines.join("\n") };
      }
      case "status":
        const lend = await investments(env, asked).catch(() => null);
        return {
          text: await each(async (c, v) => {
            // Ten companies must fit the Worker's request limit: the day's spending is for one at a time.
            const [bal, paused, proposals, spent, policy] = await Promise.all(["balance", "paused", "proposals", ...(many ? [] : ["spent_today", "policy"])].map((m) => read(c, m)));
            const open = (proposals as any[]).filter(isOpen);
            return [
              `${label(v)} ${short(v)}${paused ? " (PAUSED)" : ""}`,
              many ? `Balance ${fmt(BigInt(bal))}` : `Balance ${fmt(BigInt(bal))}, buffer ${fmt(BigInt(policy.cash_buffer))}`,
              ...(many ? [] : [`Agent spent ${fmt(BigInt(spent))} of ${fmt(BigInt(policy.daily_cap))} in 24h`]),
              open.length ? `Open proposals: ${open.map((p) => `#${p.id}`).join(", ")} (see /pending)` : lend?.has(v) ? "No bills waiting" : "No open proposals",
              ...(lend === null ? ["Investments could not be read; try again."] : lend.has(v) ? [`Investment #${lend.get(v)!.id} is waiting (see /pending)`] : []),
            ].join("\n");
          }),
        };
      case "pending": {
        const found = new Map<string, any[]>();
        // Investments too: a savings vault has no bills, so without them it would always look idle.
        const lend = await investments(env, asked).catch(() => null);
        const text = await each(async (c, v) => {
          const open = ((await read(c, "proposals")) as any[]).filter(isOpen);
          found.set(v, open);
          const invest = lend === null ? ["Investments could not be read; try again."] : lend.has(v) ? [investLine(lend.get(v)!)] : [];
          if (!open.length && !invest.length) return `${title(v)}Nothing is waiting for the owners.`;
          return `${title(v)}Waiting for the owners:\n${[...open.map((p) => `#${p.id}: ${fmt(BigInt(p.amount))} to ${short(p.payee)} (bill ${p.bill_id}). Why held: ${p.reason}`), ...invest].join("\n")}`;
        });
        const buttons = pendingButtons(asked.map((v) => ({ vault: v, name: twins(v) ? `…${v.slice(-4)}` : label(v), ids: (found.get(v) ?? []).slice(0, many ? 3 : 6).map((p) => Number(p.id)), invest: lend?.get(v)?.id })));
        return { text, buttons };
      }
      case "bills":
        return {
          text: await each(async (c, v) => {
            const bills = ((await read(c, "bills")) as any[]).filter((b) => b.active);
            if (!bills.length) return `${title(v)}No active bills.`;
            return `${title(v)}Bills Fisc may pay:\n${bills.map((b) => `${b.id}. ${b.memo}: ${fmt(BigInt(b.amount))} to ${short(b.payee)}, next due ${day(BigInt(b.next_due))}${BigInt(b.period) > 0n ? `, every ${Number(b.period) / 86400} days` : ""}`).join("\n")}`;
          }),
        };
      case "pause":
        if (!vault) return which("Pause which company?", () => "pause");
        return { text: `Paused ${label(vault)}. No payment leaves the vault until the owners unpause.\n${explorer(await guardianSend(env, vault, "pause", {}))}` };
      case "block":
        if (!vault) return which(`Block ${short(cmd.payee)} at which company?`, () => `b:${cmd.payee}`);
        return { text: `Blocked ${short(cmd.payee)} at ${label(vault)}${cmd.reason ? ` (${cmd.reason})` : ""}. Nobody can pay it now, until the owners unblock it.\n${explorer(await guardianSend(env, vault, "block_payee", { payee: cmd.payee }))}` };
      case "rejectinv":
        if (!vault) return which(`Reject investment #${cmd.proposal} at which company?`, () => `rejectinv:${cmd.proposal}`);
        return { text: `Rejected ${label(vault)}'s investment #${cmd.proposal}. The cash stays in the vault.\n${explorer(await guardianSend(env, vault, "reject_invest", { id: cmd.proposal }))}` };
      case "reject":
        if (!vault) return which(`Reject payment #${cmd.proposal} at which company?`, () => `reject:${cmd.proposal}`);
        return { text: `Rejected ${label(vault)}'s proposal #${cmd.proposal}.\n${explorer(await guardianSend(env, vault, "reject", { proposal_id: cmd.proposal }))}` };
    }
  } catch (e) {
    const why = refusal(e);
    // The vault's NotGuardian: its owner has not given this bot permission.
    if (why === "vault error #17") return { text: "This company has not let me stop payments yet. Its owner allows it once with Let the bot stop payments, in Rules on the Fisc dashboard." };
    return { text: `The vault refused: ${why}` };
  }
}

/** Every vault in the on-chain register (contracts/profile), the main vault first. */
async function registered(env: Env): Promise<string[]> {
  const out = [env.FISC_VAULT];
  if (!env.PROFILE) return out;
  try {
    const c = await client(env, env.PROFILE);
    for (let start = 0; start < 5000; start += 50) {
      const page = (await read(c, "vaults", { start })) as string[];
      out.push(...page);
      if (page.length < 50) break;
    }
  } catch {}
  return [...new Set(out)];
}

/** How many companies one chat may follow. */
export const MAX_COMPANIES = 10;
/** The companies a chat follows, including one linked before a chat could follow several. */
export async function chatVaults(env: Env, chat: string): Promise<string[]> {
  const prefix = `in:${chat}:`;
  const [many, one, main] = await Promise.all([env.FISC.list({ prefix }), env.FISC.get(`chat:${chat}`), env.FISC.get("chat")]);
  const ids = new Set([...(main === chat ? [env.FISC_VAULT] : []), ...(one ? [one] : []), ...many.keys.map((k) => k.name.slice(prefix.length))]);
  // A company moved to another chat since then belongs there.
  const at = await Promise.all([...ids].map(async (v) => [v, await vaultChat(env, v)] as const));
  return at.filter(([, c]) => c === null || c === chat).map(([v]) => v);
}
/** Stop following a company. Who linked it and the used code stay, so nobody else can replay that link. */
export async function unlink(env: Env, chat: string, vault: string): Promise<void> {
  await env.FISC.delete(`in:${chat}:${vault}`);
  await env.FISC.delete(`vault:${vault}`);
  if ((await env.FISC.get(`chat:${chat}`)) === vault) await env.FISC.delete(`chat:${chat}`);
  if (vault === env.FISC_VAULT) await env.FISC.delete("chat");
}
/**
 * Whether this Telegram user may command the vault from this chat: the person who
 * linked it, or, for a chat linked before that was recorded, a private chat's own user.
 */
export async function mayCommand(env: Env, chat: string, vault: string, from: string): Promise<boolean> {
  if (!from) return false;
  const who = await env.FISC.get(`who:${vault}`);
  return who ? who === from : chat === from;
}
/** The chat a vault's alerts go to. */
export async function vaultChat(env: Env, vault?: string): Promise<string | null> {
  const v = vault ?? env.FISC_VAULT;
  return (await env.FISC.get(`vault:${v}`)) ?? (v === env.FISC_VAULT ? await env.FISC.get("chat") : null);
}
/**
 * Whether a /start with a valid code may (re)link. A used code belongs to the chat
 * and the person who used it: nobody else can replay it, in that chat or any other.
 * Handing Telegram to someone new takes a fresh code, which only the owners can sign.
 */
export function linkRefusal(a: { used: string | null; code: string; linkedChat: string | null; chat: string; who: string | null; from?: string }): string | null {
  if (a.used !== a.code) return null; // a fresh code from the owners
  if (a.linkedChat && a.linkedChat !== a.chat) return "That link was already used by another chat.";
  if (a.who && a.who !== a.from) return "That link was already used by someone else. Ask the owners for a new one.";
  return null;
}

/**
 * "/start <code>": the code must hash to what some vault's owner signed in the
 * alert-link contract. The register says which vaults to look at, so every
 * founder's vault can link its own chat.
 */
export async function link(env: Env, chat: string, code: string, vaults?: string[], from?: string): Promise<string> {
  const h = await sha256hex(code);
  const ids = vaults ?? (await registered(env));
  const signed = await perVault(env, env.ALERT_LINK, "Link", ids);
  const links = ids.map((v) => ({ v, hex: signed.has(v) ? hexOf(new Uint8Array(signed.get(v).code_hash)) : "" }));
  const hit = links.find((l) => l.hex === h);
  if (!hit) return links.some((l) => l.hex) ? "That link does not match one the owners signed. Make a new one in the Fisc dashboard." : "No vault has linked Telegram yet: use Connect Telegram in the Fisc dashboard (Rules).";
  const vault = hit.v;
  const used = (await env.FISC.get(`link:${vault}`)) ?? (vault === env.FISC_VAULT ? await env.FISC.get("link") : null);
  const linkedChat = await vaultChat(env, vault);
  const refused = linkRefusal({ used, code: h, linkedChat, chat, who: await env.FISC.get(`who:${vault}`), from });
  if (refused) return refused;
  const others = (await chatVaults(env, chat)).filter((v) => v !== vault);
  if (others.length >= MAX_COMPANIES) return `This chat already follows ${MAX_COMPANIES} companies, the most it can. Send /unlink to drop one, then open the link again.`;
  if (linkedChat && linkedChat !== chat) await env.FISC.delete(`in:${linkedChat}:${vault}`);
  // One key per company, so linking two in a row cannot lose either.
  await env.FISC.put(`in:${chat}:${vault}`, "1");
  await env.FISC.put(`vault:${vault}`, chat);
  await env.FISC.put(`link:${vault}`, h);
  // Only the person who used the owners' link may command the vault from this chat,
  // even if the chat is a group.
  if (from) await env.FISC.put(`who:${vault}`, from);
  if (vault === env.FISC_VAULT) {
    await env.FISC.put("chat", chat);
    await env.FISC.put("link", h);
  }
  const name = (await names(env, [vault])).get(vault);
  const count = others.length ? ` This chat now follows ${others.length + 1} of ${MAX_COMPANIES} companies: every answer names its company, and /pause asks which one.` : "";
  return `Connected to ${name ? `${name}, ` : ""}Fisc vault ${short(vault)}. Alerts come here, and I answer at once.${count}\n\n${HELP}`;
}

async function onUpdate(env: Env, u: any) {
  const chat = String(u.message?.chat?.id ?? u.callback_query?.message?.chat?.id ?? "");
  const from = String(u.message?.from?.id ?? u.callback_query?.from?.id ?? "");
  const text: string = u.message?.text ?? u.callback_query?.data ?? "";
  if (!chat) return;
  const start = text.match(/^\/start\s+([A-Za-z0-9_-]{16,64})$/);
  if (start) {
    await send(env, chat, await link(env, chat, start[1], undefined, from));
    // The "/" menu follows the commands without another visit to /setup.
    return tg(env, "setMyCommands", { commands: COMMANDS.map(([command, description]) => ({ command, description })) }).catch(() => {});
  }
  const linked = await chatVaults(env, chat);
  if (!linked.length) {
    if (u.message) await send(env, chat, "This chat is not linked to a Fisc vault. The owners link it with Connect Telegram in the Fisc dashboard.");
    return;
  }
  // In a group, each person commands only the companies they linked.
  const may = await Promise.all(linked.map((v) => mayCommand(env, chat, v, from)));
  const mine = linked.filter((_, i) => may[i]);
  if (!mine.length) {
    if (u.callback_query) await tg(env, "answerCallbackQuery", { callback_query_id: u.callback_query.id, text: "Only the person who linked Fisc here can use it." }).catch(() => {});
    else await send(env, chat, "Only the person who linked Fisc to this chat can use its commands.");
    return;
  }
  const r = await handle(env, text, mine, { button: !!u.callback_query, unlink: (v) => unlink(env, chat, v) });
  if (u.callback_query) await tg(env, "answerCallbackQuery", { callback_query_id: u.callback_query.id, text: r.text.split("\n")[0].slice(0, 190) }).catch(() => {});
  const out = parts(r.text);
  for (const [i, t] of out.entries()) await send(env, chat, t, i === out.length - 1 ? (r.buttons ?? []) : []);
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
      if (!sameSecret(req.headers.get("x-telegram-bot-api-secret-token"), secret)) return new Response("forbidden", { status: 403 });
      const u = await req.json();
      ctx.waitUntil(onUpdate(env, u).catch((e) => console.error(e)));
      return new Response("ok");
    }
    if (req.method === "POST" && url.pathname === "/alert") {
      // From the agent's run: the same derived key, so no extra secret is needed.
      if (!sameSecret(req.headers.get("x-fisc-auth"), secret)) return new Response("forbidden", { status: 403 });
      const { text, buttons, vault } = (await req.json()) as { text: string; buttons?: Button[]; vault?: string };
      // Each vault's alerts go to the chat its owners linked.
      const chat = await vaultChat(env, vault);
      if (!chat) return new Response("no chat linked for this vault", { status: 409 });
      const about = vault ?? env.FISC_VAULT;
      // A chat with several companies is told which one each alert is about.
      const several = (await chatVaults(env, chat)).length > 1;
      const name = several ? `${(await names(env, [about])).get(about) ?? `Vault ${short(about)}`}\n` : "";
      await send(env, chat, (name + String(text)).slice(0, 4000), tagged(buttons ?? [], about));
      return new Response("sent");
    }
    if (url.pathname === "/setup") {
      // Only whoever holds the bot token can re-register the webhook: /setup?key=<the derived secret>.
      if (!sameSecret(url.searchParams.get("key"), secret)) return new Response("forbidden", { status: 403 });
      await tg(env, "setWebhook", { url: `${url.origin}/tg`, secret_token: secret, allowed_updates: ["message", "callback_query"], drop_pending_updates: false });
      await tg(env, "setMyCommands", { commands: COMMANDS.map(([command, description]) => ({ command, description })) });
      return new Response(`Telegram now sends @${((await tg(env, "getMe", {})) as { username: string }).username}'s messages to ${url.origin}/tg`);
    }
    return new Response("Fisc Telegram guardian. Talk to the bot in Telegram.");
  },
};
