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

/** What the agent paid each payee before, for the spike check. Kept next to the agent. */
const STATE = resolve(process.env.FISC_STATE ?? fileURLToPath(new URL("../.fisc-state.json", import.meta.url)));
type State = { history: Record<string, string[]>; refused?: string[]; telegramOffset?: number; telegramChat?: string; telegramLink?: string };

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

/** True the first time a refusal is seen; remembered with the run state (the last 500). */
export function firstRefusal(s: State, key: string): boolean {
  const seen = (s.refused ??= []);
  if (seen.includes(key)) return false;
  seen.push(key);
  s.refused = seen.slice(-500);
  return true;
}
