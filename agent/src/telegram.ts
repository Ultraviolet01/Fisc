// Telegram: alerts to the owner, and a guardian bot that can only make the
// vault stricter (pause, block a payee, reject a proposal).

import { loadState } from "./config.ts";
import { COMMANDS } from "./commands.ts";
export { parseCommand, COMMANDS, type GuardianAction } from "./commands.ts";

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

/** The key the Telegram Worker (worker/) expects on /alert: derived from the bot token, like its webhook secret. */
export async function alertKey(token: string): Promise<string> {
  const { createHash } = await import("node:crypto");
  return createHash("sha256").update(`fisc-webhook:${token}`).digest("hex").slice(0, 48);
}

/** Which vault the alerts that follow are about; the Worker sends them to that vault's chat. */
let alertVault: string | undefined;
export function alertsFor(vault: string | undefined) {
  alertVault = vault;
}

export async function notify(text: string, buttons: Button[] = []): Promise<void> {
  console.log(`[alert] ${text}`);
  // With the Worker, it knows the linked chat: hand it the alert.
  // Trimmed: a token pasted into a secret store with a trailing newline would derive another key.
  const url = process.env.FISC_ALERT_URL, token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (url && token) {
    const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json", "x-fisc-auth": await alertKey(token) }, body: JSON.stringify({ text, buttons, vault: alertVault }) });
    if (!r.ok) console.log(`[alert] the Telegram worker answered ${r.status}: ${await r.text()}`);
    return;
  }
  const cfg = tgConfig();
  if (!cfg?.chatId) return;
  // Without the Worker there is one chat: it belongs to the main vault only.
  if (alertVault && process.env.FISC_VAULT && alertVault !== process.env.FISC_VAULT) return;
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
export async function setMenu(cfg: TgConfig) {
  await api(cfg, "setMyCommands", { commands: COMMANDS.map(([command, description]) => ({ command, description })) });
}
