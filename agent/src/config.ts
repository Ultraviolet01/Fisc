// Settings come from environment variables (see ../.env.example). No secret is
// ever written to disk by this code.

import { fileURLToPath } from "node:url";
import { readFileSync, existsSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { KnownPayee } from "./guard.ts";

export function need(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`set ${name} (see agent/.env.example)`);
  return v;
}

/** The company's directory of payees it already knows, used for lookalike checks. */
export function knownPayees(): KnownPayee[] {
  const path = resolve(process.env.FISC_PAYEES ?? fileURLToPath(new URL("../payees.json", import.meta.url)));
  if (!existsSync(path)) return [];
  return JSON.parse(readFileSync(path, "utf8")) as KnownPayee[];
}

/** What each payee was paid before, by the agent or on the owners' approval. A copy of what is on chain: ledger.ts and ownpay.ts read it back if it is lost. */
const STATE = resolve(process.env.FISC_STATE ?? fileURLToPath(new URL("../.fisc-state.json", import.meta.url)));
export type State = {
  history: Record<string, string[]>;
  /** Per vault, the settled proposals already counted: [bill, payee, amount, due] if approved, 0 if rejected. */
  settled?: Record<string, Record<number, [number, string, string, string] | 0>>;
  /** The agent's own payments (ownpay.ts): how far each account was read, which were read to their end, what is read but not yet in the history, hashes already counted, and saved payments no account has explained yet. */
  own?: { cursor: Record<string, string>; waiting: Record<string, [string, string, "past"?][]>; mine: string[]; done?: Record<string, true>; held?: Record<string, string[]>; /** Older files only. */ read?: boolean };
  refused?: string[];
  telegramOffset?: number;
  telegramChat?: string;
  telegramLink?: string;
};

export function loadState(): State {
  if (!existsSync(STATE)) return { history: {} };
  return JSON.parse(readFileSync(STATE, "utf8")) as State;
}
export function saveState(s: State) {
  writeFileSync(STATE, JSON.stringify(s, null, 2));
}
export function historyOf(s: State, payee: string): bigint[] {
  return (s.history[payee] ?? []).map(BigInt);
}
export function recordPayment(s: State, payee: string, amount: bigint) {
  (s.history[payee] ??= []).push(amount.toString());
  s.history[payee] = s.history[payee].slice(-12);
}

/** Add a payment older than everything saved. With 12 newer ones already there it changes nothing. */
export function recordOlder(s: State, payee: string, amount: bigint) {
  s.history[payee] = [amount.toString(), ...(s.history[payee] ?? [])].slice(-12);
}

/** True the first time a refusal is seen; remembered with the run state (the last 500). */
export function firstRefusal(s: State, key: string): boolean {
  const seen = (s.refused ??= []);
  if (seen.includes(key)) return false;
  seen.push(key);
  s.refused = seen.slice(-500);
  return true;
}
