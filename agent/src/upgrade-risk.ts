// Moves the savings vault onto a risk check where even spacing is enforced twice:
// a new price recorder (risk gate) whose window is evenly spaced on chain, and a new
// zkVM guest image that refuses to prove an uneven window. Steps:
//   1. deploy the new gate (same oracle, asset, verifier, limit and lag; new image ID),
//   2. record Reflector's prices into it,
//   3. the savings vault's owner sets its risk policy to the new gate and image.
// Writes deployments/testnet-risk-v2.json. Needs FEE_PAYER_SECRET (the savings vault's
// owner) in agent/.env, the gate built (stellar contract build), and FISC_NEW_IMAGE:
// the image ID of prover/guest.bin as `cargo risczero build` printed it.
import { fileURLToPath } from "node:url";
import { Address, BASE_FEE, Keypair, Operation, TransactionBuilder, contract, nativeToScVal, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { TESTNET, Vault } from "./vault.ts";
import { readWindow, unevenAt } from "./risk.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const server = new rpc.Server(TESTNET.rpcUrl, { timeout: 60_000 });
const SAVINGS = "CBFK7QNK7THF3NNY5C4IBV6ISIDTLYW5KVXFFW3ZJKHINTE3GQMP5BQN";
const image = process.env.FISC_NEW_IMAGE ?? "";
if (!/^[0-9a-f]{64}$/.test(image)) throw new Error("set FISC_NEW_IMAGE to the new guest's image ID (64 hex)");
const payer = Keypair.fromSecret(process.env.FEE_PAYER_SECRET!);
const link = (h: string) => `https://stellar.expert/explorer/testnet/tx/${h}`;
const txs: Record<string, string> = {};

async function submit(op: xdr.Operation) {
  let tx = new TransactionBuilder(await server.getAccount(payer.publicKey()), { fee: BASE_FEE, networkPassphrase: TESTNET.networkPassphrase }).addOperation(op).setTimeout(120).build();
  tx = await server.prepareTransaction(tx);
  tx.sign(payer);
  const sent = await server.sendTransaction(tx);
  const done = await server.pollTransaction(sent.hash, { attempts: 60 });
  if (done.status !== "SUCCESS") throw new Error(`transaction ${sent.hash} ${done.status}`);
  return { hash: sent.hash, result: (done as rpc.Api.GetSuccessfulTransactionResponse).returnValue };
}
const signer = contract.basicNodeSigner(payer, TESTNET.networkPassphrase);
const client = (id: string): Promise<any> =>
  contract.Client.from({ contractId: id, rpcUrl: TESTNET.rpcUrl, networkPassphrase: TESTNET.networkPassphrase, publicKey: payer.publicKey(), signTransaction: signer.signTransaction, server });

// The old gate's settings carry over unchanged; only the code and the image are new.
const vault = await Vault.connect(SAVINGS);
if ((await vault.owner()) !== payer.publicKey()) throw new Error("FEE_PAYER_SECRET is not the savings vault's owner");
const old: any = await vault.risk();
const oldCfg: any = (await (await client(old.prices)).config()).result;
console.log(`old gate ${old.prices}, image ${Buffer.from(old.image_id).toString("hex")}`);

const wasm = readFileSync(`${root}target/wasm32v1-none/release/fisc_risk_gate.wasm`);
// FISC_RISK_GATE resumes with a gate an earlier run created (its transactions in FISC_TXS).
let gate = process.env.FISC_RISK_GATE ?? "";
if (gate) Object.assign(txs, JSON.parse(process.env.FISC_TXS ?? "{}"));
else {
await submit(Operation.uploadContractWasm({ wasm })).catch(() => {}); // already uploaded is fine
const created = await submit(Operation.createCustomContract({
  address: new Address(payer.publicKey()),
  wasmHash: createHash("sha256").update(wasm).digest(),
  salt: randomBytes(32),
  constructorArgs: [
    nativeToScVal(oldCfg.admin, { type: "address" }),
    nativeToScVal(oldCfg.oracle, { type: "address" }),
    xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Other"), xdr.ScVal.scvSymbol(oldCfg.asset.values[0])]),
    nativeToScVal(oldCfg.verifier, { type: "address" }),
    xdr.ScVal.scvBytes(Buffer.from(image, "hex")),
    nativeToScVal(oldCfg.target, { type: "address" }),
    nativeToScVal(oldCfg.token, { type: "address" }),
    xdr.ScVal.scvU32(oldCfg.limit_bps),
    xdr.ScVal.scvU32(oldCfg.lag),
  ],
}));
gate = scValToNative(created.result!) as string;
txs.gate_create = created.hash;
console.log(`new gate ${gate}\n${link(created.hash)}`);
const rec = await (await (await client(gate)).record()).signAndSend();
txs.record = rec.sendTransactionResponse?.hash ?? "";
}
const w = await readWindow(gate);
console.log(`recorded ${w.length} prices, evenly spaced: ${unevenAt(w) < 0}\n${link(txs.record)}`);
if (unevenAt(w) >= 0) throw new Error("the new gate's window is uneven: stop before switching the vault");

const set = await (await (await client(SAVINGS)).set_risk({ risk: { prices: gate, verifier: old.verifier, image_id: Buffer.from(image, "hex"), limit_bps: old.limit_bps, lag: old.lag } })).signAndSend();
txs.set_risk = set.sendTransactionResponse?.hash ?? "";
const now: any = await vault.risk();
if (now.prices !== gate || Buffer.from(now.image_id).toString("hex") !== image) throw new Error("the vault's risk policy did not change");
console.log(`savings vault now uses gate ${gate} and image ${image}\n${link(txs.set_risk)}`);

writeFileSync(`${root}deployments/testnet-risk-v2.json`, JSON.stringify({
  network: "testnet",
  note: "The savings vault's current risk check. Even spacing is enforced twice: the gate keeps its window one Reflector period per point, and the guest refuses to prove an uneven window. Replaces gate " + old.prices + " (deployments/testnet-risk.json).",
  vault: SAVINGS,
  gate,
  gate_wasm_hash: createHash("sha256").update(wasm).digest("hex"),
  image_id: image,
  previous: { gate: old.prices, image_id: Buffer.from(old.image_id).toString("hex") },
  oracle: oldCfg.oracle, verifier: old.verifier, target: oldCfg.target, limit_bps: old.limit_bps, lag: old.lag,
  window: { points: w.length, first: Number(w[0].ts), last: Number(w.at(-1)!.ts) },
  transactions: txs,
}, null, 2) + "\n");
console.log("wrote deployments/testnet-risk-v2.json");
