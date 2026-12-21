// Older design: this drives the FIRST lending vault, made before proof gating,
// where the gate itself approves and the agent then calls invest(). Current
// vaults check the proof in propose_invest and the owners approve (round.ts).
// The risk gate, live on testnet: a RISC Zero proof, checked on chain, that a
// move of the lending vault's idle cash stays within a value-at-risk limit,
// over Reflector prices the gate itself recorded on chain.
//
//   1. Deploy contracts/risk-gate in front of the Blend adapter: Reflector's
//      USDC/USD feed, the RISC Zero 3.2 Groth16 verifier, limit 0.5%, 1-hour returns.
//   2. record(): the gate copies Reflector's last 48 prices on chain.
//   3. fisc-prove computes the VaR over exactly those prices in the zkVM (Groth16).
//   4. Refusals first: investing with no proof, and a forged proof.
//   5. approve(): the gate rebuilds the journal from its own state and asks the verifier.
//   6. The council lets the lending vault invest in the gate; the agent invests
//      the proven amount; the agent brings part of it back (no proof needed).
//
// Needs FEE_PAYER_SECRET and AGENT_SECRET in agent/.env, the council members'
// keys, and the prover built (cd prover && cargo build --release).
// Writes deployments/testnet-risk.json. To resume after a network error once the
// proof exists: FISC_RISK_GATE=<gate> FISC_RISK_PROOF=<proof.json> (until new prices are recorded).

import { fileURLToPath } from "node:url";
import { Address, BASE_FEE, Keypair, Operation, TransactionBuilder, contract, nativeToScVal, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import { createHash, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { TESTNET } from "./vault.ts";
import { BLEND_ADAPTER } from "./risk-config.ts";
import { imageId, prove, valueAtRisk, windowHash, withinLimit, type Point } from "./risk.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const server = new rpc.Server(TESTNET.rpcUrl, { timeout: 60_000 });
const main = JSON.parse(readFileSync(`${root}deployments/testnet.json`, "utf8"));
const D = 10_000_000n;
const REFLECTOR = "CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63"; // Reflector testnet, external CEX/DEX feed
const VERIFIER = "CBZOGM7KYSSPZFLM3BX2OQMERQOJIVWLNWJK6V2ZBEJ6KY5R6BXQAZYX"; // RISC Zero 3.2 Groth16 verifier on Stellar testnet
const LENDING_COUNCIL = "CBQJ453MSJBGUD2LFN5ONRLODWM4NTPI63IH5OTV52OD5UVXQUHLRZ23";
const LIMIT_BPS = 50; // 0.5% of the move
const LAG = 12; // 12 × 5 minutes: one-hour returns
const AMOUNT = 100n * D;

const payer = Keypair.fromSecret(process.env.FEE_PAYER_SECRET!);
const agent = Keypair.fromSecret(process.env.AGENT_SECRET!);
const txs: Record<string, string> = {};
const link = (h: string) => `https://stellar.expert/explorer/testnet/tx/${h}`;
const usd = (v: bigint) => (Number(v) / 1e7).toFixed(7);

async function submit(source: Keypair, op: xdr.Operation) {
  let tx = new TransactionBuilder(await server.getAccount(source.publicKey()), { fee: BASE_FEE, networkPassphrase: TESTNET.networkPassphrase }).addOperation(op).setTimeout(120).build();
  tx = await server.prepareTransaction(tx);
  tx.sign(source);
  const sent = await server.sendTransaction(tx);
  const done = await server.pollTransaction(sent.hash, { attempts: 60 });
  if (done.status !== "SUCCESS") throw new Error(`transaction ${sent.hash} ${done.status}`);
  return { hash: sent.hash, result: (done as rpc.Api.GetSuccessfulTransactionResponse).returnValue };
}
async function client(id: string, kp?: Keypair, tries = 3): Promise<any> {
  const s = kp ? contract.basicNodeSigner(kp, TESTNET.networkPassphrase) : undefined;
  if (tries > 1) try { return await client(id, kp, 1); } catch { await new Promise((r) => setTimeout(r, 3000)); return client(id, kp, tries - 1); }
  return contract.Client.from({ contractId: id, rpcUrl: TESTNET.rpcUrl, networkPassphrase: TESTNET.networkPassphrase, publicKey: kp?.publicKey(), signTransaction: s?.signTransaction, server });
}
const send = async (p: Promise<any>) => { const s = await (await p).signAndSend(); return { hash: s.sendTransactionResponse?.hash as string, result: s.result }; };
const addr = (a: string) => nativeToScVal(a, { type: "address" });
const refusal = (e: unknown) => (String(e).match(/Error\(Contract, #\d+\)/)?.[0] ?? String(e).split("\n")[0].slice(0, 120));

// 1. The gate (or the one from an earlier run).
const image = imageId();
let gateId = process.env.FISC_RISK_GATE ?? "";
if (!gateId) {
  const wasm = readFileSync(`${root}target/wasm32v1-none/release/fisc_risk_gate.wasm`);
  await submit(payer, Operation.uploadContractWasm({ wasm })).catch(() => {});
  const created = await submit(payer, Operation.createCustomContract({
    address: new Address(payer.publicKey()), wasmHash: createHash("sha256").update(wasm).digest(), salt: randomBytes(32),
    constructorArgs: [
      addr(LENDING_COUNCIL), addr(REFLECTOR),
      xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Other"), xdr.ScVal.scvSymbol("USDC")]),
      addr(VERIFIER), xdr.ScVal.scvBytes(Buffer.from(image, "hex")), addr(BLEND_ADAPTER), addr(main.lending_token),
      xdr.ScVal.scvU32(LIMIT_BPS), xdr.ScVal.scvU32(LAG),
    ],
  }));
  gateId = scValToNative(created.result!) as string;
  txs.gate_create = created.hash;
  console.log(`risk gate ${gateId} (image ${image})\n${link(created.hash)}`);
} else {
  Object.assign(txs, JSON.parse(readFileSync(`${root}deployments/testnet-risk.partial.json`, "utf8")));
}
const gate = await client(gateId, payer);

// 2. Record Reflector's prices on chain.
if (!process.env.FISC_RISK_PROOF) {
  const rec = await send(gate.record());
  txs.record = rec.hash;
  console.log(`recorded ${rec.result} Reflector USDC prices\n${link(rec.hash)}`);
  writeFileSync(`${root}deployments/testnet-risk.partial.json`, JSON.stringify(txs));
}
const window: Point[] = (await gate.window()).result.map((p: any) => ({ ts: BigInt(p.ts), price: BigInt(p.price) }));
const onChain = Buffer.from((await gate.window_hash()).result).toString("hex");
if (windowHash(window).toString("hex") !== onChain) throw new Error("window hash mismatch");
const [lo, hi] = [window.reduce((m, p) => (p.price < m ? p.price : m), window[0].price), window.reduce((m, p) => (p.price > m ? p.price : m), 0n)];
console.log(`window: ${window.length} prices, ${new Date(Number(window[0].ts) * 1000).toISOString()} to ${new Date(Number(window.at(-1)!.ts) * 1000).toISOString()}, range ${Number(lo) / 1e14}–${Number(hi) / 1e14}`);

// 3. The VaR, then the proof.
const v = valueAtRisk(window, AMOUNT, LAG);
console.log(`VaR(95%, 1 h) of ${usd(AMOUNT)} USDC = ${usd(v)} (limit ${usd((AMOUNT * BigInt(LIMIT_BPS)) / 10_000n)}): ${withinLimit(v, AMOUNT, LIMIT_BPS) ? "within" : "over"}`);
const t0 = Date.now();
const proof = process.env.FISC_RISK_PROOF ? JSON.parse(readFileSync(process.env.FISC_RISK_PROOF, "utf8")) : prove(window, AMOUNT, LIMIT_BPS, LAG);
if (BigInt(proof.var) !== v) throw new Error("prover and agent disagree on the VaR");
console.log(`Groth16 proof in ${Math.round((Date.now() - t0) / 1000)} s, seal ${proof.seal.slice(0, 16)}…`);
const seal = Buffer.from(proof.seal, "hex");

// 4. Refusals (simulated: nothing is sent).
const lendAgent = await client(main.lending_vault, agent);
const tryIt = async (what: string, p: Promise<any>) => {
  try {
    const t = await p;
    if (rpc.Api.isSimulationError(t.simulation)) throw new Error(t.simulation.error);
    console.log(`UNEXPECTED: ${what} would go through`);
    process.exitCode = 1;
  } catch (e) {
    console.log(`refused as expected: ${what} → ${refusal(e)}`);
  }
};
const forged = Buffer.from(seal); forged[40] ^= 1;
await tryIt("approve with a forged proof", gate.approve({ vault: main.lending_vault, amount: AMOUNT, var: v, seal: forged }));
await tryIt("approve twice the proven amount", gate.approve({ vault: main.lending_vault, amount: 2n * AMOUNT, var: v, seal }));

// 5. The real approval.
const ap = await send(gate.approve({ vault: main.lending_vault, amount: AMOUNT, var: v, seal }));
txs.approve = ap.hash;
console.log(`approved: the RISC Zero verifier accepted the proof\n${link(ap.hash)}`);

// 6. The council allows the gate as a destination, the agent invests, then recalls part.
const council = (...a: string[]) => execFileSync("npx", ["tsx", "src/council-cli.ts", ...a], { encoding: "utf8", env: { ...process.env, FISC_COUNCIL: LENDING_COUNCIL, FISC_VAULT: main.lending_vault } });
const p = council("propose", "ceo", "allow-target", gateId);
const id = p.match(/proposal #(\d+)/)![1];
txs.council_propose = p.match(/tx\/(\w+)/)![1];
txs.council_approve = council("approve", "cofounder", id).match(/tx\/(\w+)/)![1];
txs.council_execute = council("execute", id).match(/tx\/(\w+)/)![1];
console.log(`council proposal #${id} executed: the lending vault may invest through the gate\n${link(txs.council_execute)}`);

await tryIt("investing twice the proven amount", lendAgent.invest({ target: gateId, amount: 2n * AMOUNT }));
const inv = await send(lendAgent.invest({ target: gateId, amount: AMOUNT }));
txs.invest = inv.hash;
console.log(`agent invested ${usd(AMOUNT)} through the gate into Blend\n${link(inv.hash)}`);
await tryIt("investing again with the approval spent", lendAgent.invest({ target: gateId, amount: AMOUNT }));
const back = 10n * D;
const rc = await send(lendAgent.recall({ caller: agent.publicKey(), target: gateId, amount: back }));
txs.recall = rc.hash;
const left = BigInt((await gate.balance({ of: main.lending_vault })).result);
console.log(`agent recalled ${usd(back)} without a proof; still invested ${usd(left)}\n${link(rc.hash)}`);

writeFileSync(`${root}deployments/testnet-risk.json`, JSON.stringify({
  network: "testnet", gate: gateId, vault: main.lending_vault, target: BLEND_ADAPTER, oracle: REFLECTOR, asset: "USDC (Reflector Other)",
  verifier: VERIFIER, image_id: image, limit_bps: LIMIT_BPS, lag: LAG, points: window.length, window_hash: onChain,
  amount: usd(AMOUNT), var: usd(v), journal: proof.journal, seal: proof.seal, transactions: txs,
}, null, 2) + "\n");
rmSync(`${root}deployments/testnet-risk.partial.json`, { force: true });
console.log("wrote deployments/testnet-risk.json");
