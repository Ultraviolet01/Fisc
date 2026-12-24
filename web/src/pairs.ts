// One company, two vaults. A vault holds one token, so on testnet a founder who pays bills in
// Circle's USDC and saves in Blend's needs two; the app shows them as one company with two
// sections. The pair is found from the names registered on chain ("Acme" and "Acme Savings"),
// so every browser finds it, and only when the vaults really hold those two tokens.

import type { Company } from "./companies";
import { BLEND_USDC, CIRCLE_USDC } from "./savings.ts";

/** The longest name the register takes (contracts/profile, MAX_NAME). */
export const MAX_NAME = 64;
const SUFFIX = " Savings";
/** The name of a company's savings vault, short enough for the register. */
export const savingsName = (company: string) => `${company.trim().slice(0, MAX_NAME - SUFFIX.length).trim()}${SUFFIX}`;

export interface Group {
  name: string;
  /** The vault that opens first: the bills one, or the only one. */
  main: Company;
  savings?: Company;
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Companies with each savings vault folded into the company it belongs to, in the order given. */
export function groupCompanies(list: Company[], tokens: Record<string, string>): Group[] {
  const groups: Group[] = list.map((c) => ({ name: c.name, main: c }));
  const folded = new Set<string>();
  for (const s of list) {
    if (tokens[s.vault] !== BLEND_USDC) continue;
    const g = groups.find((x) => tokens[x.main.vault] === CIRCLE_USDC && !x.savings && same(savingsName(x.name), s.name));
    if (!g) continue;
    g.savings = s;
    folded.add(s.vault);
  }
  return groups.filter((g) => !folded.has(g.main.vault));
}

export const groupOf = (groups: Group[], vault: string | null) => groups.find((g) => g.main.vault === vault || g.savings?.vault === vault);
