// The Telegram guardian. Its key is the vault's guardian: on chain it can
// pause, block a payee and reject a proposal, and nothing else. Messages from
// any chat other than the owner's are ignored.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { loadState, saveState } from "./config.ts";
import { fmt } from "./round.ts";
import { short } from "./guard.ts";
import { answer, getUpdates, notify, parseCommand, setMenu, tgConfig, type Button } from "./telegram.ts";
import { explorer, refusal, Vault } from "./vault.ts";

const HELP =
  "Fisc guardian. I can only make the vault stricter.\n" +
  "/balance: what each linked company holds\n" +
  "/pending: payments waiting for the owners, with Approve and Reject\n" +
  "/bills: the bills Fisc may pay\n" +
  "/vaults: the companies linked to this chat\n" +
  "/status: balance, today's spending, open proposals\n" +
  "/pause: stop every agent payment at once\n" +
  "/block G… reason: block a payee for good\n" +
  "/reject <n>: reject a proposal\n" +
  "Unpausing, approving and withdrawing are the owners' alone.";

export type Reply = string | { text: string; buttons: Button[] };
export const replyText = (r: Reply) => (typeof r === "string" ? r : r.text);

/** The companies this chat watches: FISC_VAULTS (comma-separated C… ids), or the bills and lending vaults. */
export function linkedVaults(mainId: string): { id: string; name: string }[] {
  const list = process.env.FISC_VAULTS?.split(",").map((s) => s.trim()).filter(Boolean);
  if (list?.length) return list.map((id, i) => ({ id, name: i === 0 ? "bills" : `vault ${i + 1}` }));
  const out = [{ id: mainId, name: "bills (Circle USDC)" }];
  try {
    const d = JSON.parse(readFileSync(fileURLToPath(new URL("../../deployments/testnet.json", import.meta.url)), "utf8"));
    if (d.lending_vault && d.lending_vault !== mainId) out.push({ id: d.lending_vault, name: "lending (Blend)" });
  } catch {}
  return out;
}

const isOpen = (p: { status: unknown }) => (typeof p.status === "number" ? p.status === 0 : (p.status as { tag: string }).tag === "Open");
const day = (t: bigint) => new Date(Number(t) * 1000).toISOString().slice(0, 10);

export async function status(vault: Vault): Promise<string> {
  const [bal, spent, paused, policy, proposals] = await Promise.all([
    vault.balance(),
    vault.spentToday(),
    vault.paused(),
    vault.policy(),
    vault.proposals(),
  ]);
  const open = proposals.filter((p) => (typeof p.status === "number" ? p.status === 0 : p.status.tag === "Open"));
  return [
    `Vault ${short(vault.id)}${paused ? " (PAUSED)" : ""}`,
    `Balance ${fmt(bal)}, buffer ${fmt(policy.cash_buffer)}`,
    `Agent spent ${fmt(spent)} of ${fmt(policy.daily_cap)} in 24h`,
    open.length ? `Open proposals:\n${open.map((p) => `#${p.id} bill ${p.bill_id}: ${fmt(p.amount)} to ${short(p.payee)} (${p.reason})`).join("\n")}` : "No open proposals",
  ].join("\n");
}

/** `once`: answer the commands waiting now and stop (for a scheduled job, e.g. every 15 minutes). */
export async function runBot(vault: Vault, once = false) {
  const cfg = tgConfig();
  if (!cfg) throw new Error("set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID");
  const state = loadState();
  await setMenu(cfg).catch(() => {});
  console.log(`guardian ${short(vault.address)} watching vault ${vault.id}`);
  for (;;) {
    let updates;
    try {
      updates = await getUpdates(cfg, state.telegramOffset, once ? 0 : 30);
    } catch (e) {
      console.error(e);
      if (once) return;
      await new Promise((r) => setTimeout(r, 5_000));
      continue;
    }
    for (const u of updates) {
      state.telegramOffset = u.update_id + 1;
      saveState(state);
      const chat = u.message?.chat.id ?? u.callback_query?.message?.chat.id;
      if (String(chat) !== cfg.chatId) continue; // only the owner's chat
      const text = u.message?.text ?? u.callback_query?.data ?? "";
      const reply = await handle(vault, text);
      if (u.callback_query) await answer(cfg, u.callback_query.id, replyText(reply).split("\n")[0].slice(0, 190)).catch(() => {});
      await notify(replyText(reply), typeof reply === "string" ? [] : reply.buttons);
    }
    if (once) return;
  }
}

export async function handle(vault: Vault, text: string): Promise<Reply> {
  const cmd = parseCommand(text);
  try {
    switch (cmd.kind) {
      case "error":
        return cmd.message;
      case "help":
        return HELP;
      case "status":
        return await status(vault);
      case "vaults":
        return ["Companies linked to this chat:", ...linkedVaults(vault.id).map((v) => `${v.name}: ${v.id}`), `The guardian acts on ${short(vault.id)}.`].join("\n");
      case "balance": {
        const lines: string[] = [];
        for (const v of linkedVaults(vault.id)) {
          const x = v.id === vault.id ? vault : await Vault.connect(v.id);
          const [bal, pos] = await Promise.all([x.balance(), x.positions().catch(() => [])]);
          const lent = pos.reduce((a, p) => a + BigInt(p.amount), 0n);
          lines.push(`${v.name} ${short(v.id)}: ${fmt(bal)} in the vault${lent > 0n ? `, ${fmt(lent)} lent out` : ""}`);
        }
        return lines.join("\n");
      }
      case "pending": {
        const open = (await vault.proposals()).filter(isOpen);
        if (!open.length) return "Nothing is waiting for the owners.";
        const buttons = open.slice(0, 6).flatMap((p) => [
          { text: `Approve #${p.id}`, data: `approve:${p.id}` },
          { text: `Reject #${p.id}`, data: `reject:${p.id}` },
        ]);
        return {
          text: `Waiting for the owners:\n${open.map((p) => `#${p.id}: ${fmt(p.amount)} to ${short(p.payee)} (bill ${p.bill_id}). Why held: ${p.reason}`).join("\n")}`,
          buttons,
        };
      }
      case "bills": {
        const bills = (await vault.bills()).filter((b) => b.active);
        if (!bills.length) return "No active bills.";
        return `Bills Fisc may pay:\n${bills.map((b) => `${b.id}. ${b.memo}: ${fmt(b.amount)} to ${short(b.payee)}, next due ${day(b.next_due)}${b.period > 0n ? `, every ${Number(b.period) / 86400} days` : ""}`).join("\n")}`;
      }
      case "approve":
        return `Approving #${cmd.proposal} moves money, so only the owners can: in the dashboard (Approvals), or by the council: npm run council -- propose <member> approve-bill ${cmd.proposal}. This bot can only make the vault stricter.`;
      case "pause": {
        const { hash } = await vault.pause();
        return `Paused. No payment leaves the vault until the owner unpauses.\n${explorer(hash)}`;
      }
      case "block": {
        const { hash } = await vault.blockPayee(cmd.payee);
        return `Blocked ${short(cmd.payee)}${cmd.reason ? ` (${cmd.reason})` : ""}. Nobody can pay it now, the owner included, until the owner unblocks it.\n${explorer(hash)}`;
      }
      case "reject": {
        const { hash } = await vault.reject(cmd.proposal);
        return `Rejected proposal #${cmd.proposal}.\n${explorer(hash)}`;
      }
    }
  } catch (e) {
    return `The vault refused: ${refusal(e)}`;
  }
}
