// Deferral on testnet: a small vault whose bills are offered early but would
// break the cash buffer. The agent's real round defers them, a deposit comes in,
// and the next round pays what now fits and asks the owner about what is due.
// Run: npm run demo-defer (needs FEE_PAYER_SECRET holding at least 1.80 Circle testnet USDC; amounts are in cents).

import { fileURLToPath } from "node:url";
import { Address, BASE_FEE, Keypair, Operation, TransactionBuilder, contract, nativeToScVal, rpc, scValToNative } from "@stellar/stellar-sdk";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { TESTNET, Vault } from "./vault.ts";
import { round } from "./round.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const server = new rpc.Server(TESTNET.rpcUrl, { timeout: 60_000 });
const D = 10_000_000n;
const TOKEN = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA"; // Circle's testnet USDC
const cli = (id: string) => Keypair.fromSecret(execFileSync("stellar", ["keys", "secret", id], { encoding: "utf8" }).trim());

const owner = Keypair.random();
const agent = cli("fisc-agent");
const northwind = cli("fisc-northwind").publicKey();
const payer = Keypair.fromSecret(process.env.FEE_PAYER_SECRET!);
const ok = await fetch(`https://friendbot.stellar.org/?addr=${owner.publicKey()}`);
if (!ok.ok) throw new Error(`friendbot ${ok.status}`);

async function submit(source: Keypair, op: any) {
  let tx = new TransactionBuilder(await server.getAccount(source.publicKey()), { fee: BASE_FEE, networkPassphrase: TESTNET.networkPassphrase })
    .addOperation(op).setTimeout(120).build();
  tx = await server.prepareTransaction(tx);
  tx.sign(source);
  const sent = await server.sendTransaction(tx);
  const done = await server.pollTransaction(sent.hash, { attempts: 60 });
  if (done.status !== "SUCCESS") throw new Error(`${sent.hash} ${done.status}`);
  return { hash: sent.hash, result: (done as rpc.Api.GetSuccessfulTransactionResponse).returnValue };
}
const client = (id: string, kp: Keypair) => {
  const s = contract.basicNodeSigner(kp, TESTNET.networkPassphrase);
  return contract.Client.from({ contractId: id, rpcUrl: TESTNET.rpcUrl, networkPassphrase: TESTNET.networkPassphrase, publicKey: kp.publicKey(), signTransaction: s.signTransaction, signAuthEntry: s.signAuthEntry }) as Promise<any>;
};
const send = async (p: Promise<any>) => (await (await p).signAndSend()).sendTransactionResponse?.hash as string;

const out: Record<string, unknown> = { owner: owner.publicKey(), agent: agent.publicKey(), payee: northwind, token: TOKEN };
const wasm = readFileSync(`${root}target/wasm32v1-none/release/fisc_vault.wasm`);
const c = (cents: bigint) => (cents * D) / 100n;
const policy = { per_payment_cap: c(500n), daily_cap: c(1_000n), cash_buffer: c(50n) };
const created = await submit(owner, Operation.createCustomContract({
  address: new Address(owner.publicKey()),
  wasmHash: createHash("sha256").update(wasm).digest(),
  salt: randomBytes(32),
  constructorArgs: [
    nativeToScVal(owner.publicKey(), { type: "address" }),
    nativeToScVal(agent.publicKey(), { type: "address" }),
    nativeToScVal(BigInt(Math.floor(Date.now() / 1000)) + 30n * 86_400n, { type: "u64" }),
    nativeToScVal(owner.publicKey(), { type: "address" }),
    nativeToScVal(TOKEN, { type: "address" }),
    nativeToScVal(policy, { type: { per_payment_cap: ["symbol", "i128"], daily_cap: ["symbol", "i128"], cash_buffer: ["symbol", "i128"] } }),
  ],
}));
const vaultId = scValToNative(created.result!) as string;
out.vault = vaultId;
out.create = created.hash;
console.log(`vault ${vaultId} (${created.hash})`);

const usdc = await client(TOKEN, payer);
out.fund = await send(usdc.transfer({ from: payer.publicKey(), to: vaultId, amount: c(100n) }));
const o = await client(vaultId, owner);
out.approve = await send(o.set_payee({ payee: northwind, status: 1 }));
const now = BigInt(Math.floor(Date.now() / 1000));
// Due in 2 days: the vault offers it now, but 1.00 - 0.80 leaves 0.20, under the 0.50 buffer.
out.bill_early = await send(o.add_bill({ payee: northwind, amount: c(80n), period: 0n, first_due: now + 2n * 86_400n, memo: "Northwind Hosting (due in 2 days)" }));
// Due now, and would also break the buffer: the agent asks the owner at once.
out.bill_due = await send(o.add_bill({ payee: northwind, amount: c(70n), period: 0n, first_due: now, memo: "Northwind support (due today)" }));

const v = await Vault.connect(vaultId, agent.secret());
console.log("\nRound 1, vault holds 1.00, buffer 0.50:");
const r1 = await round(v, [{ name: "Northwind Hosting", address: northwind }]);
console.table(r1);
out.round1 = r1;

out.deposit = await send(usdc.transfer({ from: payer.publicKey(), to: vaultId, amount: c(80n) }));
console.log(`\nDeposit of 0.80 more: ${out.deposit}\nRound 2, vault holds 1.80:`);
const r2 = await round(v, [{ name: "Northwind Hosting", address: northwind }]);
console.table(r2);
out.round2 = r2;

writeFileSync(`${root}deployments/testnet-defer.json`, JSON.stringify(out, (_, x) => (typeof x === "bigint" ? x.toString() : x), 2));
