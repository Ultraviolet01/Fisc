// Deferral on testnet: a small vault whose bills are offered early but would
// break the cash buffer. The agent's real round defers them, a deposit comes in,
// and the next round pays what now fits and asks the owner about what is due.
// First of all, the first bill from a new payee goes to the owner, who approves it.
// Run: npm run demo-defer (needs FEE_PAYER_SECRET holding at least 0.10 Circle testnet USDC).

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
const c = (mills: bigint) => (mills * D) / 1_000n; // thousandths of a USDC
const policy = { per_payment_cap: c(5_000n), daily_cap: c(10_000n), cash_buffer: c(20n) };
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
out.fund = await send(usdc.transfer({ from: payer.publicKey(), to: vaultId, amount: c(60n) }));
const o = await client(vaultId, owner);
out.approve = await send(o.set_payee({ payee: northwind, status: 1 }));
const now = BigInt(Math.floor(Date.now() / 1000));
// The first payment to a payee is always the owner's to approve, even an approved payee's.
out.bill_first = await send(o.add_bill({ payee: northwind, amount: c(30n), period: 0n, first_due: now, memo: "Northwind setup (first bill)" }));
const v = await Vault.connect(vaultId, agent.secret());
const payees = [{ name: "Northwind Hosting", address: northwind }];
console.log("\nRound 0, the first bill from an approved payee:");
const r0 = await round(v, payees);
console.table(r0);
out.round0 = r0;
out.first_approved = await send(o.approve({ proposal_id: 1 }));

// Due in 2 days: the vault offers it now, but 0.03 - 0.02 leaves 0.01, under the 0.02 buffer.
out.bill_early = await send(o.add_bill({ payee: northwind, amount: c(20n), period: 0n, first_due: now + 2n * 86_400n, memo: "Northwind Hosting (due in 2 days)" }));
// Due now, and would also break the buffer: the agent asks the owner at once.
out.bill_due = await send(o.add_bill({ payee: northwind, amount: c(15n), period: 0n, first_due: now, memo: "Northwind support (due today)" }));

console.log("\nRound 1, vault holds 0.03, buffer 0.02:");
const r1 = await round(v, payees);
console.table(r1);
out.round1 = r1;

out.deposit = await send(usdc.transfer({ from: payer.publicKey(), to: vaultId, amount: c(40n) }));
console.log(`\nDeposit of 0.04 more: ${out.deposit}\nRound 2, vault holds 0.07:`);
const r2 = await round(v, payees);
console.table(r2);
out.round2 = r2;

writeFileSync(`${root}deployments/testnet-defer.json`, JSON.stringify(out, (_, x) => (typeof x === "bigint" ? x.toString() : x), 2));
