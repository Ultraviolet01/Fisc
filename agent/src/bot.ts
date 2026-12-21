// The Telegram guardian. Its key is the vault's guardian: on chain it can
// pause, block a payee and reject a proposal, and nothing else. Messages from
// any chat other than the owner's are ignored.

import { loadState, saveState } from "./config.ts";
import { fmt } from "./round.ts";
import { short } from "./guard.ts";
import { answer, getUpdates, notify, parseCommand, tgConfig } from "./telegram.ts";
import { explorer, refusal, type Vault } from "./vault.ts";

const HELP =
  "Fisc guardian. I can only make the vault stricter.\n" +
  "/status: balance, today's spending, open proposals\n/pause: stop all payments\n/block G…: block a payee\n/reject <n>: reject a proposal\n" +
  "Unpausing, approving and withdrawing are the owners' alone, through the dashboard.";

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
      if (u.callback_query) await answer(cfg, u.callback_query.id, reply.split("\n")[0].slice(0, 190)).catch(() => {});
      await notify(reply);
    }
    if (once) return;
  }
}

export async function handle(vault: Vault, text: string): Promise<string> {
  const cmd = parseCommand(text);
  try {
    switch (cmd.kind) {
      case "error":
        return cmd.message;
      case "help":
        return HELP;
      case "status":
        return await status(vault);
      case "pause": {
        const { hash } = await vault.pause();
        return `Paused. No payment leaves the vault until the owner unpauses.\n${explorer(hash)}`;
      }
      case "block": {
        const { hash } = await vault.blockPayee(cmd.payee);
        return `Blocked ${short(cmd.payee)}. Nobody can pay it now, the owner included, until the owner unblocks it.\n${explorer(hash)}`;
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
