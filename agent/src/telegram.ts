// Telegram: alerts to the owner, and a guardian bot that can only make the
// vault stricter (pause, block a payee, reject a proposal).

import { loadState } from "./config.ts";

export interface TgConfig {
  token: string;
  /** The owner's chat: linked from the dashboard (saved in the agent's state), or TELEGRAM_CHAT_ID. "" until linked. */
  chatId: string;
}

export function tgConfig(): TgConfig | undefined {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return undefined;
  return { token, chatId: process.env.TELEGRAM_CHAT_ID || loadState().telegramChat || "" };
}

async function api(cfg: TgConfig, method: string, body: unknown): Promise<any> {
  const res = await fetch(`https://api.telegram.org/bot${cfg.token}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const out = (await res.json()) as { ok: boolean; result?: unknown; description?: string };
  if (!out.ok) throw new Error(`telegram ${method}: ${out.description}`);
  return out.result;
}

export type Button = { text: string; data: string };

/** Send an alert; with no Telegram settings it goes to the console only. */
// Two buttons a row, so "Approve #4 | Reject #4" sit side by side.
const rows = <T>(xs: T[]): T[][] => xs.reduce<T[][]>((r, x, i) => (i % 2 ? r[r.length - 1].push(x) : r.push([x]), r), []);

export async function notify(text: string, buttons: Button[] = []): Promise<void> {
  console.log(`[alert] ${text}`);
  const cfg = tgConfig();
  if (!cfg?.chatId) return;
  await api(cfg, "sendMessage", {
    chat_id: cfg.chatId,
    text,
    disable_web_page_preview: true,
    reply_markup: buttons.length ? { inline_keyboard: rows(buttons.map((b) => ({ text: b.text, callback_data: b.data }))) } : undefined,
  });
}

export interface Update {
  update_id: number;
  message?: { chat: { id: number }; text?: string };
  callback_query?: { id: string; data?: string; message?: { chat: { id: number } } };
}

export async function say(cfg: TgConfig, chatId: string, text: string) {
  await api(cfg, "sendMessage", { chat_id: chatId, text, disable_web_page_preview: true });
}

export async function getUpdates(cfg: TgConfig, offset: number | undefined, timeout = 30): Promise<Update[]> {
  return api(cfg, "getUpdates", { offset, timeout, allowed_updates: ["message", "callback_query"] });
}
export async function answer(cfg: TgConfig, callbackId: string, text: string) {
  await api(cfg, "answerCallbackQuery", { callback_query_id: callbackId, text });
}

/** What a guardian command asks for. Only these three exist: there is nothing to loosen with. */
export type GuardianAction =
  | { kind: "pause" }
  | { kind: "block"; payee: string; reason: string }
  | { kind: "approve"; proposal: number }
  | { kind: "balance" }
  | { kind: "pending" }
  | { kind: "bills" }
  | { kind: "vaults" }
  | { kind: "reject"; proposal: number }
  | { kind: "status" }
  | { kind: "help" };

const STELLAR_ACCOUNT = /^G[A-Z2-7]{55}$/;

/** Parse "/pause", "/block G… reason", "/reject 3", or a button's "reject:3" / "block:G…" / "approve:3". */
export function parseCommand(text: string): GuardianAction | { kind: "error"; message: string } {
  const [cmd, arg, ...more] = text.trim().replace(/^\//, "").replace(":", " ").split(/\s+/);
  switch (cmd?.toLowerCase().replace(/@.*/, "")) {
    case "pause":
      return { kind: "pause" };
    case "block":
      if (!arg || !STELLAR_ACCOUNT.test(arg)) return { kind: "error", message: "usage: /block G… (a Stellar account)" };
      return { kind: "block", payee: arg, reason: more.join(" ").slice(0, 200) };
    case "reject": {
      const n = Number(arg);
      if (!Number.isInteger(n) || n <= 0) return { kind: "error", message: "usage: /reject <proposal number>" };
      return { kind: "reject", proposal: n };
    }
    case "status":
      return { kind: "status" };
    case "balance":
      return { kind: "balance" };
    case "pending":
      return { kind: "pending" };
    case "bills":
      return { kind: "bills" };
    case "vaults":
      return { kind: "vaults" };
    case "start":
    case "help":
      return { kind: "help" };
    case "approve": {
      // Only from the Approve button: it explains how the owners approve.
      const n = Number(arg);
      if (!Number.isInteger(n) || n <= 0) return { kind: "error", message: "usage: approve <proposal number>" };
      return { kind: "approve", proposal: n };
    }
    case "unpause":
    case "withdraw":
    case "unblock":
      return { kind: "error", message: `${cmd} is the owner's alone: it is decided by the owners in the dashboard. This bot can only make the vault stricter.` };
    default:
      return { kind: "error", message: "commands: /balance, /pending, /bills, /vaults, /status, /pause, /block G… reason, /reject <n>" };
  }
}

/** The menu Telegram shows when the owner types "/". */
export const COMMANDS = [
  ["balance", "what each linked company holds"],
  ["pending", "payments waiting for the owners, with Approve and Reject"],
  ["bills", "the bills Fisc may pay"],
  ["pause", "stop every agent payment at once"],
  ["block", "G… reason: block a payee for good"],
  ["reject", "<n>: reject a waiting payment"],
  ["vaults", "the companies linked to this chat"],
  ["status", "balance, today's spending, open proposals"],
] as const;
export async function setMenu(cfg: TgConfig) {
  await api(cfg, "setMyCommands", { commands: COMMANDS.map(([command, description]) => ({ command, description })) });
}
