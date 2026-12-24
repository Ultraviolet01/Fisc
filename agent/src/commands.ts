// The guardian's commands, parsed the same way by the agent (agent/src/bot.ts) and the
// Telegram Worker (worker/). No Node APIs here.

export type GuardianAction =
  | { kind: "pause" }
  | { kind: "block"; payee: string; reason: string }
  | { kind: "approve"; proposal: number }
  | { kind: "balance" }
  | { kind: "pending" }
  | { kind: "bills" }
  | { kind: "vaults" }
  | { kind: "unlink" }
  | { kind: "reject"; proposal: number }
  | { kind: "rejectinv"; proposal: number }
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
    case "rejectinv": {
      const n = Number(arg);
      if (!Number.isInteger(n) || n <= 0) return { kind: "error", message: "usage: /rejectinv <investment number>" };
      return { kind: "rejectinv", proposal: n };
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
    case "unlink":
      return { kind: "unlink" };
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
  ["rejectinv", "<n>: reject a proposed investment"],
  ["vaults", "the companies linked to this chat"],
  ["status", "balance, today's spending, open proposals"],
  ["unlink", "stop following a company here"],
] as const;

/** One help line: "/reject <n>: …" for commands that take arguments, "/pause: …" otherwise. */
export const helpLine = ([c, d]: readonly [string, string]) => (/^(<|G…)/.test(d) ? `/${c} ${d}` : `/${c}: ${d}`);
