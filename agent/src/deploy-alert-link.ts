// Deploys contracts/alert-link (one per network; it serves every Fisc vault)
// and records it in deployments/testnet.json as "alert_link".
import { fileURLToPath } from "node:url";
import { Address, BASE_FEE, Keypair, Operation, TransactionBuilder, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { TESTNET } from "./vault.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const server = new rpc.Server(TESTNET.rpcUrl, { timeout: 60_000 });
const payer = Keypair.fromSecret(process.env.FEE_PAYER_SECRET!);
async function submit(op: xdr.Operation) {
  let tx = new TransactionBuilder(await server.getAccount(payer.publicKey()), { fee: BASE_FEE, networkPassphrase: TESTNET.networkPassphrase }).addOperation(op).setTimeout(120).build();
  tx = await server.prepareTransaction(tx);
  tx.sign(payer);
  const s = await server.sendTransaction(tx);
  const d = await server.pollTransaction(s.hash, { attempts: 60 });
  if (d.status !== "SUCCESS") throw new Error(`${s.hash} ${d.status}`);
  return { hash: s.hash, result: (d as rpc.Api.GetSuccessfulTransactionResponse).returnValue };
}
const wasm = readFileSync(`${root}target/wasm32v1-none/release/fisc_alert_link.wasm`);
await submit(Operation.uploadContractWasm({ wasm })).catch(() => {});
const r = await submit(Operation.createCustomContract({ address: new Address(payer.publicKey()), wasmHash: createHash("sha256").update(wasm).digest(), salt: randomBytes(32), constructorArgs: [] }));
const id = scValToNative(r.result!) as string;
const p = `${root}deployments/testnet.json`;
const d = JSON.parse(readFileSync(p, "utf8"));
d.alert_link = id;
writeFileSync(p, JSON.stringify(d, null, 2) + "\n");
console.log(`alert link ${id}\nhttps://stellar.expert/explorer/testnet/tx/${r.hash}`);
