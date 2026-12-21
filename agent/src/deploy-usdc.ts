// A second vault that holds real Circle testnet USDC instead of the CUSD test
// dollar. The fee payer account (FEE_PAYER_SECRET), which received USDC from
// Circle's faucet, owns it and funds it. Writes deployments/testnet-usdc.json.

import { fileURLToPath } from "node:url";
import { Address, Asset, BASE_FEE, Keypair, Operation, TransactionBuilder, contract, nativeToScVal, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { TESTNET } from "./vault.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const server = new rpc.Server(TESTNET.rpcUrl, { timeout: 60_000 });
const D = 10_000_000n;
const USDC = new Asset("USDC", "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5"); // Circle's testnet issuer
const token = USDC.contractId(TESTNET.networkPassphrase);

const cli = (n: string) => Keypair.fromSecret(execFileSync("stellar", ["keys", "secret", `fisc-${n}`], { encoding: "utf8" }).trim());
const owner = Keypair.fromSecret(process.env.FEE_PAYER_SECRET!);
const [agent, guardian, northwind, atlas, fraud] = ["agent", "guardian", "northwind", "atlas", "fraud"].map(cli);

async function submit(source: Keypair, op: xdr.Operation) {
  let tx = new TransactionBuilder(await server.getAccount(source.publicKey()), { fee: BASE_FEE, networkPassphrase: TESTNET.networkPassphrase })
    .addOperation(op).setTimeout(120).build();
  if (tx.operations[0].type === "invokeHostFunction") tx = await server.prepareTransaction(tx);
  tx.sign(source);
  const sent = await server.sendTransaction(tx);
  if (sent.status === "ERROR") throw new Error(`send failed ${sent.hash}`);
  const done = await server.pollTransaction(sent.hash, { attempts: 60 });
  if (done.status !== "SUCCESS") throw new Error(`transaction ${sent.hash} ${done.status}`);
  return { hash: sent.hash, result: (done as rpc.Api.GetSuccessfulTransactionResponse).returnValue };
}
const client = (id: string, kp: Keypair) => {
  const s = contract.basicNodeSigner(kp, TESTNET.networkPassphrase);
  return contract.Client.from({ contractId: id, rpcUrl: TESTNET.rpcUrl, networkPassphrase: TESTNET.networkPassphrase, publicKey: kp.publicKey(), signTransaction: s.signTransaction, server }) as Promise<any>;
};
const send = async (p: Promise<any>) => { const s = await (await p).signAndSend(); return { hash: s.sendTransactionResponse?.hash as string, result: s.result }; };

// Payees must opt in to USDC before they can be paid.
for (const kp of [northwind, atlas, fraud]) {
  try { await submit(kp, Operation.changeTrust({ asset: USDC })); } catch (e) { console.log(`trustline ${kp.publicKey().slice(0, 5)}: ${String(e).slice(0, 80)}`); }
}

const wasm = readFileSync(`${root}target/wasm32v1-none/release/fisc_vault.wasm`);
await submit(owner, Operation.uploadContractWasm({ wasm })).catch(() => {}); // already uploaded is fine
const policy = { per_payment_cap: 5n * D, daily_cap: 8n * D, cash_buffer: 4n * D };
const created = await submit(owner, Operation.createCustomContract({
  address: new Address(owner.publicKey()),
  wasmHash: createHash("sha256").update(wasm).digest(),
  salt: randomBytes(32),
  constructorArgs: [
    nativeToScVal(owner.publicKey(), { type: "address" }),
    nativeToScVal(agent.publicKey(), { type: "address" }),
    nativeToScVal(BigInt(Math.floor(Date.now() / 1000)) + 90n * 86400n, { type: "u64" }),
    nativeToScVal(guardian.publicKey(), { type: "address" }),
    nativeToScVal(token, { type: "address" }),
    nativeToScVal(policy, { type: { per_payment_cap: ["symbol", "i128"], daily_cap: ["symbol", "i128"], cash_buffer: ["symbol", "i128"] } }),
  ],
}));
const vault = scValToNative(created.result!) as string;
console.log(`vault ${vault} (${created.hash})`);

const txs: Record<string, string> = { create: created.hash };
txs.fund = (await send((await client(token, owner)).transfer({ from: owner.publicKey(), to: vault, amount: 15n * D }))).hash;
const v = await client(vault, owner);
txs.approve_northwind = (await send(v.set_payee({ payee: northwind.publicKey(), status: 1 }))).hash;
txs.approve_atlas = (await send(v.set_payee({ payee: atlas.publicKey(), status: 1 }))).hash;
const now = BigInt(Math.floor(Date.now() / 1000));
const bills: [string, Keypair, bigint, string][] = [
  ["routine", northwind, 3n * D, "Northwind Hosting monthly"],
  ["over_cap", atlas, 6n * D, "Atlas Cloud annual support"],
  ["lookalike", fraud, 3n * D, "Northw1nd Hosting new bank details"],
];
const ids: Record<string, number> = {};
for (const [label, payee, amount, memo] of bills) {
  const r = await send(v.add_bill({ payee: payee.publicKey(), amount, period: 30n * 86400n, first_due: now, memo }));
  ids[label] = r.result; txs[`bill_${label}`] = r.hash;
}
writeFileSync(`${root}deployments/testnet-usdc.json`, JSON.stringify({
  network: "testnet", vault, token, asset: `USDC:${USDC.issuer}`, owner: owner.publicKey(), agent: agent.publicKey(), guardian: guardian.publicKey(),
  bills: ids, policy: Object.fromEntries(Object.entries(policy).map(([a, b]) => [a, b.toString()])), funded: "15 USDC", transactions: txs,
}, null, 2) + "\n");
console.log("wrote deployments/testnet-usdc.json", ids);
