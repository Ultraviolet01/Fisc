// Deploy a council of three (2 approvals needed) and a CUSD vault it owns,
// then run the demo: one approval is not enough, two are, and the company is
// handed to a buyer. Writes deployments/testnet-council.json.

import { fileURLToPath } from "node:url";
import { Address, Asset, BASE_FEE, Keypair, Operation, TransactionBuilder, contract, nativeToScVal, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { TESTNET } from "./vault.ts";
import { Council, COUNCIL_ERRORS } from "./council.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const server = new rpc.Server(TESTNET.rpcUrl, { timeout: 60_000 });
const D = 10_000_000n;
const KEYFILE = fileURLToPath(new URL("../.fisc-keys.json", import.meta.url));
const saved: Record<string, string> = existsSync(KEYFILE) ? JSON.parse(readFileSync(KEYFILE, "utf8")) : {};

async function key(name: string) {
  let kp: Keypair;
  try { kp = Keypair.fromSecret(execFileSync("stellar", ["keys", "secret", `fisc-${name}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim()); }
  catch {
    if (!saved[`fisc-${name}`]) { saved[`fisc-${name}`] = Keypair.random().secret(); writeFileSync(KEYFILE, JSON.stringify(saved, null, 2)); }
    kp = Keypair.fromSecret(saved[`fisc-${name}`]);
  }
  try { await server.getAccount(kp.publicKey()); } catch { await fetch(`https://friendbot.stellar.org/?addr=${kp.publicKey()}`); }
  return kp;
}
async function submit(source: Keypair, op: xdr.Operation) {
  let tx = new TransactionBuilder(await server.getAccount(source.publicKey()), { fee: BASE_FEE, networkPassphrase: TESTNET.networkPassphrase }).addOperation(op).setTimeout(120).build();
  tx = await server.prepareTransaction(tx);
  tx.sign(source);
  const sent = await server.sendTransaction(tx);
  const done = await server.pollTransaction(sent.hash, { attempts: 60 });
  if (done.status !== "SUCCESS") throw new Error(`transaction ${sent.hash} ${done.status}`);
  return { hash: sent.hash, result: (done as rpc.Api.GetSuccessfulTransactionResponse).returnValue };
}
async function create(payer: Keypair, wasmFile: string, args: xdr.ScVal[]) {
  const wasm = readFileSync(`${root}target/wasm32v1-none/release/${wasmFile}`);
  await submit(payer, Operation.uploadContractWasm({ wasm })).catch(() => {});
  const r = await submit(payer, Operation.createCustomContract({
    address: new Address(payer.publicKey()), wasmHash: createHash("sha256").update(wasm).digest(), salt: randomBytes(32), constructorArgs: args,
  }));
  return { id: scValToNative(r.result!) as string, hash: r.hash };
}
const refused = (e: unknown) => {
  const m = String(e).match(/Error\(Contract, #(\d+)\)/);
  return m ? COUNCIL_ERRORS[Number(m[1])] ?? `#${m[1]}` : String(e).slice(0, 120);
};

const [ceo, cofounder, accountant, buyer, agent, issuer] = await Promise.all(["ceo", "cofounder", "accountant", "buyer", "agent", "issuer"].map(key));
const payer = Keypair.fromSecret(process.env.FEE_PAYER_SECRET!);
const addr = (k: Keypair) => nativeToScVal(k.publicKey(), { type: "address" });
const txs: Record<string, string> = {};

const council = await create(payer, "fisc_council.wasm", [xdr.ScVal.scvVec([addr(ceo), addr(cofounder), addr(accountant)]), xdr.ScVal.scvU32(2)]);
txs.council_create = council.hash;
console.log(`council ${council.id}`);

const cusd = new Asset("CUSD", issuer.publicKey());
const token = cusd.contractId(TESTNET.networkPassphrase);
// Accounts must opt in to CUSD before they can receive it.
for (const k of [ceo, cofounder, accountant, buyer]) {
  const tx = new TransactionBuilder(await server.getAccount(k.publicKey()), { fee: BASE_FEE, networkPassphrase: TESTNET.networkPassphrase })
    .addOperation(Operation.changeTrust({ asset: cusd })).setTimeout(60).build();
  tx.sign(k);
  const sent = await server.sendTransaction(tx);
  await server.pollTransaction(sent.hash, { attempts: 30 });
}
const policy = { per_payment_cap: 2_000n * D, daily_cap: 3_000n * D, cash_buffer: 1_000n * D };
const vault = await create(payer, "fisc_vault.wasm", [
  nativeToScVal(council.id, { type: "address" }), addr(agent),
  nativeToScVal(BigInt(Math.floor(Date.now() / 1000)) + 90n * 86400n, { type: "u64" }),
  nativeToScVal(null), nativeToScVal(token, { type: "address" }),
  nativeToScVal(policy, { type: { per_payment_cap: ["symbol", "i128"], daily_cap: ["symbol", "i128"], cash_buffer: ["symbol", "i128"] } }),
]);
txs.vault_create = vault.hash;
console.log(`vault ${vault.id} (owner: the council)`);
// A fresh issuer's CUSD has no token contract yet: deploy it (an existing one is kept).
await submit(payer, Operation.createStellarAssetContract({ asset: cusd })).catch(() => {});
const s = contract.basicNodeSigner(issuer, TESTNET.networkPassphrase);
const sac: any = await contract.Client.from({ contractId: token, rpcUrl: TESTNET.rpcUrl, networkPassphrase: TESTNET.networkPassphrase, publicKey: issuer.publicKey(), signTransaction: s.signTransaction, server });
txs.mint = (await (await sac.mint({ to: vault.id, amount: 5_000n * D })).signAndSend()).sendTransactionResponse?.hash;

const c = new Council(council.id);
const steps: { step: string; outcome: string; hash?: string }[] = [];
const log = (step: string, outcome: string, hash?: string) => { steps.push({ step, outcome, hash }); console.log(`${step}: ${outcome}${hash ? " " + hash : ""}`); };

// 1. Withdraw 250 CUSD to the accountant to pay an auditor: proposed by the CEO.
const withdraw = { call: { target: vault.id, fn: "withdraw", args: [addr(accountant), nativeToScVal(250n * D, { type: "i128" })] } };
const p1 = await c.propose(ceo, withdraw, "Pay the auditor 250 CUSD");
log("CEO proposes withdrawing 250 for the auditor", `proposal #${p1.result}`, p1.hash);
try { await c.execute(ceo, p1.result); log("execute with 1 of 3 approvals", "ACCEPTED (bug)"); } catch (e) { log("execute with 1 of 3 approvals", `refused: ${refused(e)}`); }
try { await c.propose(buyer, withdraw, "outsider"); log("an outsider proposes", "ACCEPTED (bug)"); } catch (e) { log("an outsider proposes", `refused: ${refused(e)}`); }
const a1 = await c.approve(cofounder, p1.result);
log("co-founder approves", "2 of 3", a1.hash);
const e1 = await c.execute(accountant, p1.result);
log("execute", "paid 250 to the accountant", e1.hash);

// 2. A proposal the others object to.
const p2 = await c.propose(ceo, { call: { target: vault.id, fn: "withdraw", args: [addr(ceo), nativeToScVal(4_000n * D, { type: "i128" })] } }, "Move 4,000 to my own account");
log("CEO proposes sending 4,000 to the CEO", `proposal #${p2.result}`, p2.hash);
log("co-founder objects", "", (await c.object(cofounder, p2.result)).hash);
log("accountant objects", "now rejected: 2 can no longer approve", (await c.object(accountant, p2.result)).hash);
try { await c.execute(ceo, p2.result); log("CEO executes anyway", "ACCEPTED (bug)"); } catch (e) { log("CEO executes anyway", `refused: ${refused(e)}`); }

// 3. Hand the company to a buyer. set_owner also asks the buyer to sign, so the buyer runs it.
const p3 = await c.propose(ceo, { call: { target: vault.id, fn: "set_owner", args: [addr(buyer)] } }, "Sell the company to Buyer Ltd");
log("CEO proposes handing the vault to the buyer", `proposal #${p3.result}`, p3.hash);
log("accountant approves", "2 of 3", (await c.approve(accountant, p3.result)).hash);
const e3 = await c.execute(buyer, p3.result, true);
log("buyer executes and accepts", "the buyer now owns the vault", e3.hash);

writeFileSync(`${root}deployments/testnet-council.json`, JSON.stringify({
  network: "testnet", council: council.id, vault: vault.id, token, threshold: 2,
  members: { ceo: ceo.publicKey(), cofounder: cofounder.publicKey(), accountant: accountant.publicKey() }, buyer: buyer.publicKey(), transactions: txs, demo: steps,
}, null, 2) + "\n");
console.log("wrote deployments/testnet-council.json");
