// The register of named vaults, kept on chain by contracts/profile. Each round
// reads it to find every vault that has given its agent role to Fisc's key.

import { contract } from "@stellar/stellar-sdk";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { PatientServer, TESTNET } from "./vault.ts";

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
  // Every run starts here and can do nothing without the list, so it waits longest for a busy server: about a minute.
  const server = new PatientServer(TESTNET.rpcUrl, { timeout: 30_000 });
  server.waits = [1_000, 3_000, 6_000, 15_000, 30_000];
  const c = (await contract.Client.from({ contractId: profile, rpcUrl: TESTNET.rpcUrl, networkPassphrase: TESTNET.networkPassphrase, server })) as any;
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
/** Every vault build Fisc ever offered for new vaults (deployments/testnet.json, known_vault_wasm). */
export const KNOWN_VAULT_CODE: Set<string> = new Set(
  (JSON.parse(readFileSync(new URL("../../deployments/testnet.json", import.meta.url), "utf8")).known_vault_wasm as string[]) ?? [],
);

export async function vaultsToServe(
  me: string,
  main: string | undefined,
  registered: string[],
  read: (id: string) => Promise<{ agent: string; expires: bigint; code?: string }>,
  now = BigInt(Math.floor(Date.now() / 1000)),
): Promise<{ serve: string[]; skipped: { id: string; why: string }[] }> {
  const ids = [...new Set([...(main ? [main] : []), ...registered])];
  const serve: string[] = [];
  const skipped: { id: string; why: string }[] = [];
  for (const id of ids) {
    try {
      const v = await read(id);
      // Anyone can register a contract that names this key as its agent. Serve only
      // contracts running Fisc vault code, so the agent never signs into code it does not know.
      if (v.code !== undefined && !KNOWN_VAULT_CODE.has(v.code)) skipped.push({ id, why: `unknown code ${v.code.slice(0, 8)}…, not a Fisc vault` });
      else if (v.agent !== me) skipped.push({ id, why: "another agent key" });
      else if (v.expires <= now) skipped.push({ id, why: "agent key expired" });
      else serve.push(id);
    } catch (e) {
      skipped.push({ id, why: `unreadable: ${(e as Error).message.split("\n")[0].slice(0, 80)}` });
    }
  }
  return { serve, skipped };
}
