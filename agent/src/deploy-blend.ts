// Fisc on Blend, live on testnet: a vault whose idle cash the agent lends in
// Blend's TestnetV2 pool through contracts/blend-adapter.
//
// Blend's testnet pool lends its own test USDC (issuer GATALT…), not Circle's,
// so the fee-payer account first buys some with test XLM on Soroswap.
// Writes deployments/testnet-blend.json.

import { fileURLToPath } from "node:url";
import { Address, Asset, BASE_FEE, Keypair, Operation, TransactionBuilder, contract, nativeToScVal, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { TESTNET } from "./vault.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const server = new rpc.Server(TESTNET.rpcUrl, { timeout: 60_000 });
const D = 10_000_000n;
export const BLEND = {
  pool: "CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF", // TestnetV2, from blend-capital/blend-utils testnet.contracts.json
  usdc: "CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU",
  usdcAsset: new Asset("USDC", "GATALTGTWIOT6BUDBCZM3Q4OQ4BO2COLOAZ7IYSKPLC2PMSOPPGF5V56"),
  xlm: "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
};
const SOROSWAP = { router: "CCJUD55AG6W5HAI5LRVNKAE5WDP5XGZBUDS5WNTIVDU7O264UZZE7BRD", factory: "CDP3HMUH6SMS3S7NPGNDJLULCOXXEPSHY4JKUKMBNQMATHDHWXRRJTBY" };

const owner = Keypair.fromSecret(process.env.FEE_PAYER_SECRET!);
const agent = Keypair.fromSecret(process.env.AGENT_SECRET!);
const txs: Record<string, string> = {};

async function submit(source: Keypair, op: xdr.Operation) {
  let tx = new TransactionBuilder(await server.getAccount(source.publicKey()), { fee: BASE_FEE, networkPassphrase: TESTNET.networkPassphrase }).addOperation(op).setTimeout(120).build();
  if (tx.operations[0].type === "invokeHostFunction") tx = await server.prepareTransaction(tx);
  tx.sign(source);
  const sent = await server.sendTransaction(tx);
  const done = await server.pollTransaction(sent.hash, { attempts: 60 });
  if (done.status !== "SUCCESS") throw new Error(`transaction ${sent.hash} ${done.status}`);
  return { hash: sent.hash, result: (done as rpc.Api.GetSuccessfulTransactionResponse).returnValue };
}
async function client(id: string, kp?: Keypair): Promise<any> {
  const s = kp ? contract.basicNodeSigner(kp, TESTNET.networkPassphrase) : undefined;
  return contract.Client.from({ contractId: id, rpcUrl: TESTNET.rpcUrl, networkPassphrase: TESTNET.networkPassphrase, publicKey: kp?.publicKey(), signTransaction: s?.signTransaction, server });
}
const send = async (p: Promise<any>) => { const s = await (await p).signAndSend(); return { hash: s.sendTransactionResponse?.hash as string, result: s.result }; };
const unwrap = (r: any) => (r && typeof r === "object" && "value" in r ? r.value : r);
const usd = (v: bigint | number) => (Number(v) / 1e7).toFixed(7);

// 1. Blend's test USDC, bought with test XLM on Soroswap.
const acct = await server.getAccount(owner.publicKey());
const balances = (await (await fetch(`https://horizon-testnet.stellar.org/accounts/${owner.publicKey()}`)).json()).balances as any[];
if (!balances.some((b) => b.asset_code === "USDC" && b.asset_issuer === BLEND.usdcAsset.issuer)) {
  txs.trustline = (await submit(owner, Operation.changeTrust({ asset: BLEND.usdcAsset }))).hash;
}
void acct;
const pairId = unwrap((await (await client(SOROSWAP.factory)).get_pair({ token_a: BLEND.xlm, token_b: BLEND.usdc })).result);
const pair = await client(pairId);
const [r0, r1] = unwrap((await pair.get_reserves()).result) as bigint[];
const t0 = unwrap((await pair.token_0()).result);
const [rx, ru] = t0 === BLEND.xlm ? [r0, r1] : [r1, r0];
const xlmIn = 3_000n * D;
const quote = (xlmIn * 997n * ru) / (rx * 1000n + xlmIn * 997n);
console.log(`Soroswap XLM/USDC: ${usd(rx)} XLM / ${usd(ru)} USDC; 3000 XLM should buy ~${usd(quote)} USDC`);
const usdc = await client(BLEND.usdc, owner);
let held0 = BigInt((await usdc.balance({ id: owner.publicKey() })).result);
if (held0 < 300n * D) {
  const router = await client(SOROSWAP.router, owner);
  const swap = await send(router.swap_exact_tokens_for_tokens({
    amount_in: xlmIn, amount_out_min: (quote * 95n) / 100n, path: [BLEND.xlm, BLEND.usdc], to: owner.publicKey(),
    deadline: BigInt(Math.floor(Date.now() / 1000) + 600),
  }));
  txs.swap = swap.hash;
  console.log(`swap ${swap.hash}`);
  held0 = BigInt((await usdc.balance({ id: owner.publicKey() })).result);
}
const bought = held0;
console.log(`holding ${usd(bought)} Blend test USDC`);

// 2. The adapter, pointed at Blend's live pool.
async function create(file: string, args: xdr.ScVal[]) {
  const wasm = readFileSync(`${root}target/wasm32v1-none/release/${file}`);
  await submit(owner, Operation.uploadContractWasm({ wasm })).catch(() => {});
  const r = await submit(owner, Operation.createCustomContract({ address: new Address(owner.publicKey()), wasmHash: createHash("sha256").update(wasm).digest(), salt: randomBytes(32), constructorArgs: args }));
  return { id: scValToNative(r.result!) as string, hash: r.hash };
}
const addr = (a: string) => nativeToScVal(a, { type: "address" });
const adapter = await create("fisc_blend_adapter.wasm", [addr(BLEND.pool), addr(BLEND.usdc)]);
txs.adapter_create = adapter.hash;
console.log(`adapter ${adapter.id}`);

// 3. A vault for Blend's test USDC: buffer 20, so most of the cash is spare.
const policy = { per_payment_cap: 50n * D, daily_cap: 80n * D, cash_buffer: 20n * D };
const vault = await create("fisc_vault.wasm", [
  addr(owner.publicKey()), addr(agent.publicKey()), nativeToScVal(BigInt(Math.floor(Date.now() / 1000)) + 90n * 86400n, { type: "u64" }),
  nativeToScVal(null), addr(BLEND.usdc),
  nativeToScVal(policy, { type: { per_payment_cap: ["symbol", "i128"], daily_cap: ["symbol", "i128"], cash_buffer: ["symbol", "i128"] } }),
]);
txs.vault_create = vault.hash;
const fund = (bought / D) * D; // whole dollars
txs.fund = (await send(usdc.transfer({ from: owner.publicKey(), to: vault.id, amount: fund }))).hash;
const asOwner = await client(vault.id, owner);
txs.allow_adapter = (await send(asOwner.set_target({ target: adapter.id, allowed: true }))).hash;
console.log(`vault ${vault.id}: funded ${usd(fund)}, adapter allowed`);

// 4. The agent lends the spare cash to Blend.
const asAgent = await client(vault.id, agent);
const spare = BigInt((await asAgent.spare()).result);
const inv = await send(asAgent.invest({ target: adapter.id, amount: spare }));
txs.invest = inv.hash;
const ad = await client(adapter.id);
const pool = await client(BLEND.pool);
const index = unwrap((await pool.get_reserve({ asset: BLEND.usdc })).result).config.index;
const pos = unwrap((await pool.get_positions({ address: adapter.id })).result);
const bal0 = BigInt((await ad.balance({ of: vault.id })).result);
console.log(`invest ${inv.hash}: lent ${usd(spare)}; vault's balance in Blend ${usd(bal0)}`);

// 5. Wait and read again: Blend's share price moves with every ledger of borrowing.
await new Promise((r) => setTimeout(r, 120_000));
const bal1 = BigInt((await ad.balance({ of: vault.id })).result);
console.log(`two minutes later: ${usd(bal1)} (${bal1 > bal0 ? "+" + usd(bal1 - bal0) + " interest" : "no change yet"})`);

// 6. The agent recalls 25 for upcoming bills.
const before = BigInt((await asAgent.balance()).result);
const rec = await send(asAgent.recall({ caller: agent.publicKey(), target: adapter.id, amount: 25n * D }));
txs.recall = rec.hash;
const after = BigInt((await asAgent.balance()).result);
console.log(`recall ${rec.hash}: vault cash ${usd(before)} → ${usd(after)}; still in Blend ${usd(BigInt((await ad.balance({ of: vault.id })).result))}`);

writeFileSync(`${root}deployments/testnet-blend.json`, JSON.stringify({
  network: "testnet", vault: vault.id, adapter: adapter.id, blend_pool: BLEND.pool, token: BLEND.usdc, asset: `USDC:${BLEND.usdcAsset.issuer}`,
  owner: owner.publicKey(), agent: agent.publicKey(), funded: usd(fund), invested: usd(spare),
  balance_after_invest: usd(bal0), balance_two_minutes_later: usd(bal1), recalled: "25", transactions: txs,
}, null, 2) + "\n");
console.log("wrote deployments/testnet-blend.json");
