// Two kinds of company: one pays bills in Circle's USDC, one saves in Blend's test USDC.
// On testnet they must be two vaults: a vault holds one token for life, and Blend's testnet
// pool lends only Blend's own test USDC. (On mainnet both would be Circle's USDC.)

import { Buffer } from "buffer";
import deployment from "../../deployments/testnet.json";
import riskDeployment from "../../deployments/testnet-risk-v2.json";

export type CompanyKind = "bills" | "savings";
export const CIRCLE_USDC = deployment.token;
export const BLEND_USDC = deployment.lending_token;
export const tokenOf = (kind: CompanyKind) => (kind === "savings" ? BLEND_USDC : CIRCLE_USDC);

/** The only place spare cash may go: the adapter in front of Blend's pool, which can only pay back the vault it came from. */
export const LEND_TARGET = riskDeployment.target;
/** The smallest amount worth a proof (FISC_MIN_MOVE in .github/workflows/agent.yml), in stroops. */
export const MIN_LEND = 50n * 10_000_000n;

/** The risk policy every lending proposal must prove it meets: at most 0.5% value at risk, on recorded Reflector prices. */
export const riskPolicy = () => ({
  prices: riskDeployment.gate,
  verifier: riskDeployment.verifier,
  image_id: Buffer.from(riskDeployment.image_id, "hex"),
  limit_bps: riskDeployment.limit_bps,
  lag: riskDeployment.lag,
});

/** When a lending proposal can no longer be approved, in seconds: 2 hours after the prices it was proven on (a day after it was made, on older vaults). */
export const lendDeadline = (i: { at: bigint; prices_at?: bigint }) => (i.prices_at !== undefined ? Number(i.prices_at) + 7200 : Number(i.at) + 86400);
/** The lending proposal the owner can still act on, if any. */
export const waitingLend = <T extends { at: bigint; prices_at?: bigint }>(i: T | undefined | null, now = Date.now() / 1000): T | undefined => (i && now < lendDeadline(i) ? i : undefined);

/** A savings vault with no bills listed: the app shows it as savings only, without bills, payees or payment limits. */
export const onlySaves = (s: { lending?: LendingSetup; bills: { active: boolean }[] }) => !!s.lending && !s.bills.some((b) => b.active);

export interface LendingSetup { risk: boolean; allowed: boolean; limitBps?: number }
/** The owner's signatures still missing before Fisc may propose lending, in order: the limit comes before the permission. */
export function lendingSteps(s: LendingSetup): { label: string; method: string; args: Record<string, unknown> }[] {
  return [
    ...(s.risk ? [] : [{ label: "Set the risk limit", method: "set_risk", args: { risk: riskPolicy() } }]),
    ...(s.allowed ? [] : [{ label: "Allow lending to Blend", method: "set_target", args: { target: LEND_TARGET, allowed: true } }]),
  ];
}
