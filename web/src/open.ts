// Opening a vault: create it with Fisc's agent, then sign its name into the on-chain register.

import deployment from "../../deployments/testnet.json";
import { act, companiesOf, createVault, vaultToken, type Policy, type Signer } from "./chain";
import { savingsName } from "./pairs";
import { BLEND_USDC, tokenOf, type CompanyKind } from "./savings";

const PROFILE = (deployment as { profile?: string }).profile;
const D = 10_000_000n;

export async function openVault(signer: Signer, kind: CompanyKind, name: string, policy: Policy, onStep?: (step: "vault" | "name") => void) {
  onStep?.("vault");
  const { vault, hash } = await createVault(signer, { wasmHash: deployment.new_vault_wasm_hash, owner: signer.address, agent: deployment.agent, agentDays: 90, token: tokenOf(kind), policy });
  // Record the name on chain too, so the Telegram bot and other browsers show it.
  // A second signature; if it is declined the company still works under this browser's name.
  onStep?.("name");
  if (PROFILE) await act(PROFILE, signer, "set_name", { vault, name }).catch(() => {});
  return { vault, hash };
}

/** The company's savings vault: the one already registered under its name, or a new one with no buffer. */
export async function openSavings(signer: Signer, company: string, onStep?: (step: "vault" | "name") => void): Promise<{ vault: string; name: string }> {
  const name = savingsName(company);
  for (const c of await companiesOf(PROFILE, signer.address)) {
    if (c.name.trim().toLowerCase() === name.toLowerCase() && (await vaultToken(c.vault)) === BLEND_USDC) return { vault: c.vault, name: c.name };
  }
  const { vault } = await openVault(signer, "savings", name, { per_payment_cap: 1_000n * D, daily_cap: 2_500n * D, cash_buffer: 0n }, onStep);
  return { vault, name };
}
