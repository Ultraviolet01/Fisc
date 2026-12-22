// npm run tour: the main demonstration, read from the live testnet in about a
// minute. No keys, no wallet, signs nothing. It reads the two vaults of the demo
// company, checks every transaction in deployments/showcase.json succeeded, and
// says which deployed vault shows each capability. Exits non-zero if any check fails.
import { readFileSync } from "node:fs";
import { Vault, explorer } from "./vault.ts";
import { registeredVaults } from "./registry.ts";
import { readWindow, unevenAt } from "./risk.ts";
import { creditedTo, decodeBurn, decodeReceive, hookNames, SEPOLIA_USDC, STELLAR_DOMAIN, STELLAR_TOKEN_MESSENGER, type Receipt } from "./cctpcheck.ts";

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
{
  // The risk check the vault trusts: the recorded gate and guest image, and a window evenly spaced on chain.
  const want = JSON.parse(readFileSync(new URL("../../deployments/testnet-risk-v2.json", import.meta.url), "utf8"));
  const img = risk ? Buffer.from(risk.image_id as any).toString("hex") : "";
  check(!!risk && risk.prices === want.gate && img === want.image_id, `it trusts guest image ${img.slice(0, 8)}… (refuses uneven price windows) and gate ${short(want.gate)} (keeps them even on chain)`);
  const w = await readWindow(want.gate);
  check(w.length > 0 && unevenAt(w) < 0, `that gate's window now: ${w.length} prices, every one ${w.length > 1 ? Number(w[1].ts - w[0].ts) / 60 : "?"} minutes after the last`);
}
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
// ---- CCTP: not only "the transactions succeeded" but "the right amount reached the right place" ----
// The decoding is in cctpcheck.ts, tested on the real receipts (cctpcheck.test.ts, run in CI).
async function receipt(hash: string): Promise<Receipt | undefined> {
  for (let i = 0; i < 4; i++) {
    try {
      const r = await fetch("https://ethereum-sepolia-rpc.publicnode.com", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getTransactionReceipt", params: [hash] }),
        signal: AbortSignal.timeout(20_000),
      });
      if (r.ok) return (await r.json()).result ?? undefined;
    } catch {}
    await new Promise((d) => setTimeout(d, 1500 * (i + 1)));
  }
  return undefined;
}
/** Circle's attestation service: the burn's message, decoded. */
async function circleMessage(domain: number, tx: string): Promise<any> {
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(`https://iris-api-sandbox.circle.com/v2/messages/${domain}?transactionHash=${tx}`, { signal: AbortSignal.timeout(20_000) });
      if (r.ok) return (await r.json()).messages?.[0];
    } catch {}
    await new Promise((d) => setTimeout(d, 1500 * (i + 1)));
  }
  return undefined;
}
const usd6 = (n: bigint) => `${n / 1_000_000n}.${(n % 1_000_000n).toString().padStart(6, "0")}`;

async function checkCctp(k: { stellar_to_sepolia: any; sepolia_to_stellar: any }) {
  // Stellar to Sepolia: the burn's message (per Circle) is the one the Sepolia mint received, for this recipient and amount.
  const a = k.stellar_to_sepolia;
  const m = await circleMessage(STELLAR_DOMAIN, a.stellar_burn);
  const body = m?.decodedMessage?.decodedMessageBody ?? {};
  check(m?.status === "complete" && m?.decodedMessage?.destinationDomain === "0" && body.mintRecipient?.toLowerCase() === a.recipient && body.amount === a.amount_6dp,
    `Stellar burn, per Circle: ${body.amount ? usd6(BigInt(body.amount)) : "?"} USDC for ${body.mintRecipient ?? "?"} on Ethereum, attested (${m?.status ?? "no answer"})`);
  const r = await receipt(a.sepolia_mint);
  const got = r && decodeReceive(r);
  check(!!got && got.nonce === m?.eventNonce && got.sourceDomain === STELLAR_DOMAIN && got.sender === STELLAR_TOKEN_MESSENGER,
    `Sepolia received that very message (nonce ${String(m?.eventNonce ?? "?").slice(0, 12)}…), sent from Stellar by Circle's ${short(STELLAR_TOKEN_MESSENGER)}`);
  check(!!got && got.recipient === a.recipient && got.token === SEPOLIA_USDC && got.amount === BigInt(a.amount_6dp),
    `Sepolia: ${got ? usd6(got.amount) : "?"} USDC minted to ${got?.recipient ?? "?"}`);

  // Sepolia to Stellar: the burn names the bills vault, and the vault is credited the amount less Circle's fee.
  const b = k.sepolia_to_stellar;
  check(await evmSucceeded(b.sepolia_approve), `Sepolia approve: https://sepolia.etherscan.io/tx/${b.sepolia_approve}`);
  const br = await receipt(b.sepolia_burn);
  const burn = br && decodeBurn(br);
  check(!!burn && burn.token === SEPOLIA_USDC && burn.amount === BigInt(b.amount_6dp) && burn.destinationDomain === STELLAR_DOMAIN,
    `Sepolia burn: ${burn ? usd6(burn.amount) : "?"} USDC to Stellar`);
  const bm = await circleMessage(0, b.sepolia_burn);
  const bb = bm?.decodedMessage?.decodedMessageBody ?? {};
  check(bm?.status === "complete" && bm?.decodedMessage?.destinationDomain === String(STELLAR_DOMAIN) && bb.amount === b.amount_6dp && hookNames(bb.hookData, b.vault),
    `per Circle, attested and forwarded to ${short(b.vault)}`);
  const fee = BigInt(bb.feeExecuted ?? 0);
  const want = (BigInt(b.amount_6dp) - fee) * 10n; // 6 decimals on Ethereum, 7 on Stellar
  const ops = await fetch(`https://horizon-testnet.stellar.org/transactions/${b.stellar_mint}/operations`, { signal: AbortSignal.timeout(20_000) }).then((x) => x.json()).catch(() => undefined);
  const credited = creditedTo(ops?._embedded?.records ?? [], b.vault);
  check(credited === want, `Stellar: the bills vault credited ${credited / 10_000_000n}.${(credited % 10_000_000n).toString().padStart(7, "0")} Circle USDC (${usd6(BigInt(b.amount_6dp))} less Circle's ${usd6(fee)} fee)`);
}

for (const c of show.capabilities as { what: string; vault: string; txs: Record<string, string>; cctp_checks?: any }[]) {
  console.log(`\n  ${c.what}\n  vault ${c.vault}`);
  for (const [step, h] of Object.entries(c.txs)) check(await succeeded(h), `${step}: ${explorer(h)}`);
  if (c.cctp_checks) await checkCctp(c.cctp_checks);
  if ((c as any).note) console.log(`       ${(c as any).note}`);
}

console.log(failed ? `\nTOUR FAILED: ${failed} check(s) did not hold` : "\nTOUR PASSED: every check held on the live testnet");
process.exitCode = failed ? 1 : 0;
