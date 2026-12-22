// npm run tour: the main demonstration, read from the live testnet in about a
// minute. No keys, no wallet, signs nothing. It reads the two vaults of the demo
// company, checks every transaction in deployments/showcase.json succeeded, and
// says which deployed vault shows each capability. Exits non-zero if any check fails.
import { readFileSync } from "node:fs";
import { Vault, explorer } from "./vault.ts";
import { registeredVaults } from "./registry.ts";

const show = JSON.parse(readFileSync(new URL("../../deployments/showcase.json", import.meta.url), "utf8"));
const agentKey = JSON.parse(readFileSync(new URL("../../deployments/testnet.json", import.meta.url), "utf8")).agent as string;
const usd = (x: bigint) => (Number(x) / 1e7).toFixed(2);
const short = (s: string) => `${s.slice(0, 6)}…${s.slice(-4)}`;
let failed = 0;
const check = (ok: boolean, what: string) => {
  console.log(`  ${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failed++;
};

const registered = await registeredVaults();

console.log("\n1. Bills vault: the agent pays listed bills in Circle USDC; anything doubtful goes to the owners");
const bills = await Vault.connect(show.vaults.bills.id);
const [bal, list, props, owner, agent] = await Promise.all([bills.balance(), bills.bills(), bills.proposals(), bills.owner(), bills.agent()]);
console.log(`  ${short(bills.id)}  balance ${usd(bal)} USDC, ${list.length} bills listed, ${props.length} proposals on record, owned by council ${short(owner)}`);
check(agent === agentKey, `its agent is Fisc's scheduled key ${short(agentKey)}`);
check(registered.includes(bills.id), "it is in the on-chain register the 15-minute agent serves");

console.log("\n2. Savings vault: the agent proves value at risk with RISC Zero and proposes; the owner approves");
const sav = await Vault.connect(show.vaults.savings.id);
const [sbal, pos, last, risk, sagent] = await Promise.all([sav.balance(), sav.positions(), sav.lastInvestment(), sav.risk(), sav.agent()]);
const inBlend = pos.reduce((a, p) => a + p.amount, 0n);
console.log(`  ${short(sav.id)}  in the vault ${usd(sbal)}, in Blend ${usd(inBlend)} (Blend test USDC)`);
check(sagent === agentKey, `its agent is the same scheduled key ${short(agentKey)}`);
check(registered.includes(sav.id), "it is in the same register");
check(!!risk && Number(risk.limit_bps) > 0, `risk policy: value at risk at most ${risk ? Number(risk.limit_bps) / 100 : "?"}%, proofs checked by verifier ${risk ? short(risk.verifier) : "?"}`);
if (last) console.log(`  latest investment #${last.id}: ${usd(last.amount)}, proven value at risk ${usd(last.var)}, status ${["waiting", "approved", "rejected"][Number(last.status)] ?? last.status}`);

console.log("\n3. Every capability, the deployed vault that shows it, and its transactions (checked now)");
async function succeeded(hash: string): Promise<boolean> {
  for (let i = 0; i < 4; i++) {
    try {
      const r = await fetch(`https://horizon-testnet.stellar.org/transactions/${hash}`, { signal: AbortSignal.timeout(20_000) });
      if (r.status === 404) return false;
      if (r.ok) return (await r.json()).successful === true;
    } catch {}
    await new Promise((d) => setTimeout(d, 1500 * (i + 1)));
  }
  return false;
}
/** An Ethereum Sepolia transaction that went through (receipt status 1), read from a public node. */
async function evmSucceeded(hash: string): Promise<boolean> {
  for (let i = 0; i < 4; i++) {
    try {
      const r = await fetch("https://ethereum-sepolia-rpc.publicnode.com", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getTransactionReceipt", params: [hash] }),
        signal: AbortSignal.timeout(20_000),
      });
      if (r.ok) {
        const j = await r.json();
        if (j.result === null) return false;
        if (j.result) return j.result.status === "0x1";
      }
    } catch {}
    await new Promise((d) => setTimeout(d, 1500 * (i + 1)));
  }
  return false;
}
for (const c of show.capabilities as { what: string; vault: string; txs: Record<string, string>; evm_txs?: Record<string, string> }[]) {
  console.log(`\n  ${c.what}\n  vault ${c.vault}`);
  for (const [step, h] of Object.entries(c.txs)) check(await succeeded(h), `${step}: ${explorer(h)}`);
  for (const [step, h] of Object.entries(c.evm_txs ?? {})) check(await evmSucceeded(h), `${step}: https://sepolia.etherscan.io/tx/${h}`);
  if ((c as any).note) console.log(`       ${(c as any).note}`);
}

console.log(failed ? `\nTOUR FAILED: ${failed} check(s) did not hold` : "\nTOUR PASSED: every check held on the live testnet");
process.exitCode = failed ? 1 : 0;
