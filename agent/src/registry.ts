// The register of named vaults, kept on chain by contracts/profile. Each round
// reads it to find every vault that has given its agent role to Fisc's key.

import { contract } from "@stellar/stellar-sdk";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { TESTNET } from "./vault.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));

export function profileId(): string | undefined {
  if (process.env.FISC_PROFILE) return process.env.FISC_PROFILE;
  try {
    return JSON.parse(readFileSync(`${root}deployments/testnet.json`, "utf8")).profile;
  } catch {
    return undefined;
  }
}

/** Every registered vault, paging through `vaults(start)` 50 at a time. */
export async function registeredVaults(profile = profileId()): Promise<string[]> {
  if (!profile) return [];
  const c = (await contract.Client.from({ contractId: profile, rpcUrl: TESTNET.rpcUrl, networkPassphrase: TESTNET.networkPassphrase })) as any;
  const out: string[] = [];
  for (let start = 0; ; start += 50) {
    const page = (await c.vaults({ start })).result as string[];
    out.push(...page);
    if (page.length < 50) return out;
  }
}

/**
 * The vaults this agent key may serve: the main vault first, then every registered
 * vault whose agent is this key and whose key has not expired. Others are skipped:
 * the vault itself would refuse the key anyway.
 */
export async function vaultsToServe(
  me: string,
  main: string | undefined,
  registered: string[],
  read: (id: string) => Promise<{ agent: string; expires: bigint }>,
  now = BigInt(Math.floor(Date.now() / 1000)),
): Promise<{ serve: string[]; skipped: { id: string; why: string }[] }> {
  const ids = [...new Set([...(main ? [main] : []), ...registered])];
  const serve: string[] = [];
  const skipped: { id: string; why: string }[] = [];
  for (const id of ids) {
    try {
      const v = await read(id);
      if (v.agent !== me) skipped.push({ id, why: "another agent key" });
      else if (v.expires <= now) skipped.push({ id, why: "agent key expired" });
      else serve.push(id);
    } catch (e) {
      skipped.push({ id, why: `unreadable: ${(e as Error).message.split("\n")[0].slice(0, 80)}` });
    }
  }
  return { serve, skipped };
}
