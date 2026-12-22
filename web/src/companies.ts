// The companies this browser knows for an account. Fisc has no factory
// contract, so a vault you create is remembered here; the demo company is
// listed for everyone, and its council members see it as theirs.

import deployment from "../../deployments/testnet.json";

export interface Company {
  vault: string;
  name: string;
}

export const DEMO: Company = { vault: deployment.vault, name: "Orbit Studio" };

const key = (account: string) => `fisc-companies:${account}`;

export function savedCompanies(account: string): Company[] {
  try {
    const v = JSON.parse(localStorage.getItem(key(account)) ?? "[]");
    return Array.isArray(v) ? v.filter((c) => typeof c?.vault === "string" && typeof c?.name === "string") : [];
  } catch {
    return [];
  }
}

export function saveCompany(account: string, c: Company) {
  const list = [...savedCompanies(account).filter((x) => x.vault !== c.vault), c];
  try {
    localStorage.setItem(key(account), JSON.stringify(list));
  } catch {
    /* private mode: the company lasts for this page only */
  }
  return list;
}

/** Saved companies, then the demo company. */
export function companiesFor(account: string | null): Company[] {
  const mine = account ? savedCompanies(account) : [];
  return [...mine, ...(mine.some((c) => c.vault === DEMO.vault) ? [] : [DEMO])];
}

/** Names for the demo's accounts, so the pages read like a company's books. */
export const NAMES: Record<string, string> = {
  ...Object.fromEntries(
    Object.entries(deployment.payees).map(([k, v]) => [v, k === "fraud" ? "Unknown account" : `${k[0].toUpperCase()}${k.slice(1)}`]),
  ),
  ...Object.fromEntries(
    Object.entries((deployment as { council_members?: Record<string, string> }).council_members ?? {}).map(([k, v]) => [v, k === "ceo" ? "CEO" : `${k[0].toUpperCase()}${k.slice(1)}`]),
  ),
  // The savings vault's Blend adapter (deployments/showcase.json), where proof-backed investments go.
  CCQGJYJC5Y2OJJBBKXYRBD4DHZTDEWZTO3SE7UWHDUVPPA4VVOSSVGC4: "Blend pool",
  [deployment.agent]: "Fisc agent",
  [deployment.guardian]: "Telegram guardian",
  ...((deployment as { savings?: string }).savings ? { [(deployment as { savings?: string }).savings!]: "Blend savings" } : {}),
  [deployment.owner]: "Owners' council",
};
