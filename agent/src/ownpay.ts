// The payments the agent made alone, read back from the blockchain.
//
// Every one is a transaction from the agent's own account, and Horizon keeps an account's whole
// history, with what each transaction moved. So the agent's saved file is only a copy: if it is
// lost, or a run dies between paying and saving, the next round reads what is missing.
//
// Each payment counts once. The round notes the hash of what it pays (`mine`), so reading that
// transaction back later does not add it again.

import { loadState, recordOlder, recordPayment, saveState, type State } from "./config.ts";
import { historyKey } from "./ledger.ts";

const HORIZON = process.env.HORIZON_URL ?? "https://horizon-testnet.stellar.org";
const PAGE = 200;

interface Op {
  paging_token: string;
  transaction_hash: string;
  transaction_successful: boolean;
  asset_balance_changes?: { type: string; from?: string; to?: string; amount: string }[];
}

const units = (v: string) => {
  const m = /^(\d+)(?:\.(\d{1,7}))?$/.exec(v);
  if (!m) throw new Error(`bad amount ${v} from Horizon`);
  return BigInt(m[1]) * 10_000_000n + BigInt((m[2] ?? "").padEnd(7, "0"));
};

/** Saved payments that no account has explained yet: the history, less the owners' approvals it includes. */
function unexplained(state: State): Record<string, string[]> {
  const held = Object.fromEntries(Object.entries(state.history).map(([key, amounts]) => [key, [...amounts]]));
  for (const [vault, settled] of Object.entries(state.settled ?? {})) for (const p of Object.values(settled)) {
    if (!p) continue;
    const left = held[historyKey(vault, p[1])] ?? [], i = left.indexOf(p[2]);
    if (i >= 0) left.splice(i, 1);
  }
  return held;
}

/** Every one of these accounts has been read to its end at least once. Each is tracked by its own address. */
export const ownComplete = (state: State, agents: string[]) => agents.every((a) => state.own?.done?.[a] === true);

/**
 * Read what these agent accounts did since the last time, and set aside the payments not yet in
 * the history (`takeOwn` adds them). True once each of these accounts has been read to its end:
 * until then the history may have holes. Needs only public addresses. The first is the agent's
 * own; the rest are keys it replaced, so what they paid is older.
 */
export async function readOwnPayments(state: State, agents: string[], o: { fetch?: typeof fetch; maxPages?: number } = {}): Promise<boolean> {
  const own = (state.own ??= { cursor: {}, waiting: {}, mine: [] });
  if (!own.done) {
    // Saved by the version with one flag for all: it covered the accounts it had read then, and no others.
    own.done = own.read ? Object.fromEntries(Object.keys(own.cursor).map((a) => [a, true as const])) : {};
    delete own.read;
  }
  // An account's first read may meet payments the file already holds, saved before their hashes were
  // noted. Those are matched by amount, against saved payments nothing has explained yet. What is
  // left stays with the state: for a read that stops halfway, and for a past key added later.
  if (!ownComplete(state, agents)) own.held ??= unexplained(state);
  let left = o.maxPages ?? 100;
  for (const agent of agents) {
    for (;;) {
      if (left-- <= 0) break;
      const at = own.cursor[agent];
      const r = await (o.fetch ?? fetch)(`${HORIZON}/accounts/${agent}/operations?order=asc&limit=${PAGE}${at ? `&cursor=${at}` : ""}`, { signal: AbortSignal.timeout(15_000) });
      if (!r.ok) throw new Error(`Horizon answered ${r.status}`);
      const ops = ((await r.json()) as { _embedded?: { records?: Op[] } })._embedded?.records;
      if (!Array.isArray(ops)) throw new Error("Horizon's answer was not a list of operations");
      for (const op of ops) {
        // From a contract to an account, in a transaction this account sent: a vault paying a bill.
        const paid = op.transaction_successful ? (op.asset_balance_changes ?? []).filter((c) => c.type === "transfer" && c.from?.startsWith("C") && c.to?.startsWith("G")).map((c) => ({ vault: c.from!, payee: c.to!, amount: String(units(c.amount)) })) : [];
        const noted = own.mine.indexOf(op.transaction_hash);
        if (noted >= 0) own.mine.splice(noted, 1);
        else for (const { vault, payee, amount } of paid) {
          if (!own.done[agent]) {
            const left = own.held?.[historyKey(vault, payee)] ?? [], i = left.indexOf(amount);
            if (i >= 0) { left.splice(i, 1); continue; }
          }
          (own.waiting[vault] ??= []).push(agent === agents[0] ? [payee, amount] : [payee, amount, "past"]);
        }
        own.cursor[agent] = op.paging_token;
      }
      if (ops.length < PAGE) { own.done[agent] = true; break; }
    }
  }
  return ownComplete(state, agents);
}

/**
 * Bring the saved history up to date. False if any of these accounts was never read to its end:
 * then the history may have holes, and nothing is paid on it. If Horizon is down but every
 * account was read before, the saved copy is used.
 */
export async function syncOwn(agents: string[], o: { fetch?: typeof fetch; maxPages?: number } = {}): Promise<boolean> {
  const state = loadState();
  await readOwnPayments(state, agents, o).catch((e) => console.log(`own payments not read from Horizon: ${(e as Error).message.split("\n")[0]}`));
  saveState(state);
  return ownComplete(state, agents);
}

/**
 * Add this vault's read-back payments to its history. Only once every account is read. Called after the owners' approvals, so after
 * a full rebuild the newest entries, which "usual amount" compares with, are the agent's own.
 * A replaced key's payments go in front: they are older than anything saved since.
 */
export function takeOwn(state: State, vault: string) {
  const waiting = state.own?.waiting[vault] ?? [];
  for (const [payee, amount, past] of waiting) if (!past) recordPayment(state, historyKey(vault, payee), BigInt(amount));
  for (const [payee, amount, past] of [...waiting].reverse()) if (past) recordOlder(state, historyKey(vault, payee), BigInt(amount));
  if (state.own) delete state.own.waiting[vault];
}

/** Note a payment just made and added to the history, so reading it back does not count it twice. */
export function noteOwn(state: State, hash: string) {
  const own = (state.own ??= { cursor: {}, waiting: {}, mine: [] });
  own.mine = [...own.mine, hash].slice(-500);
}
