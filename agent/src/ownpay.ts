// The payments the agent made alone, read back from the blockchain.
//
// Every one is a transaction from the agent's own account, and Horizon keeps an account's whole
// history, with what each transaction moved. So the agent's saved file is only a copy: if it is
// lost, or a run dies between paying and saving, the next round reads what is missing.
//
// Each payment counts once. The round notes the hash of what it pays (`mine`), so reading that
// transaction back later does not add it again.

import { historyOf, recordPayment, type State } from "./config.ts";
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

/**
 * Read what these agent accounts did since the last time, and set aside the payments not yet in
 * the history (`takeOwn` adds them). True once everything has been read at least once: until then
 * the history may be incomplete. Needs only public addresses.
 */
export async function readOwnPayments(state: State, agents: string[], o: { fetch?: typeof fetch; maxPages?: number } = {}): Promise<boolean> {
  const own = (state.own ??= { cursor: {}, waiting: {}, mine: [] });
  // A file saved before hashes were noted: match what it already holds by amount, once.
  const held = new Map<string, string[]>();
  let left = o.maxPages ?? 100;
  let all = true;
  for (const agent of agents) {
    for (;;) {
      if (left-- <= 0) { all = false; break; }
      const at = own.cursor[agent];
      const r = await (o.fetch ?? fetch)(`${HORIZON}/accounts/${agent}/operations?order=asc&limit=${PAGE}${at ? `&cursor=${at}` : ""}`, { signal: AbortSignal.timeout(15_000) });
      if (!r.ok) throw new Error(`Horizon answered ${r.status}`);
      const ops = ((await r.json()) as { _embedded?: { records?: Op[] } })._embedded?.records;
      if (!Array.isArray(ops)) throw new Error("Horizon's answer was not a list of operations");
      for (const op of ops) {
        // From a contract to an account, in a transaction this account sent: a vault paying a bill.
        const paid = op.transaction_successful ? (op.asset_balance_changes ?? []).filter((c) => c.type === "transfer" && c.from?.startsWith("C") && c.to?.startsWith("G")) : [];
        const noted = own.mine.indexOf(op.transaction_hash);
        if (noted >= 0) own.mine.splice(noted, 1);
        else for (const c of paid) {
          const key = historyKey(c.from!, c.to!), amount = String(units(c.amount));
          if (!own.read) {
            if (!held.has(key)) held.set(key, historyOf(state, key).map(String));
            const i = held.get(key)!.indexOf(amount);
            if (i >= 0) { held.get(key)!.splice(i, 1); continue; }
          }
          (own.waiting[c.from!] ??= []).push([c.to!, amount]);
        }
        own.cursor[agent] = op.paging_token;
      }
      if (ops.length < PAGE) break;
    }
  }
  if (all) own.read = true;
  return own.read === true;
}

/**
 * Add this vault's read-back payments to its history. Called after the owners' approvals, so after
 * a full rebuild the newest entries, which "usual amount" compares with, are the agent's own.
 */
export function takeOwn(state: State, vault: string) {
  for (const [payee, amount] of state.own?.waiting[vault] ?? []) recordPayment(state, historyKey(vault, payee), BigInt(amount));
  if (state.own) delete state.own.waiting[vault];
}

/** Note a payment just made and added to the history, so reading it back does not count it twice. */
export function noteOwn(state: State, hash: string) {
  const own = (state.own ??= { cursor: {}, waiting: {}, mine: [] });
  own.mine = [...own.mine, hash].slice(-500);
}
