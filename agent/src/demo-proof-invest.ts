// Live run of proof-gated investing: a vault on the current code, owned by the
// fee payer, invests Blend test USDC into Blend only with a RISC Zero proof that
// the amount's value at risk is inside the owners' limit.
//   1. create the vault, fund it, allow the Blend adapter, set the risk policy
//   2. record fresh Reflector prices on chain (the risk gate is the recorder)
//   3. refusals, simulated: no real proof, a value at risk over the limit
//   4. prove (Groth16, a few minutes), the agent proposes with the proof (nothing moves),
//      the owner approves (the money moves), reusing the proof is refused
//   5. recall the money from Blend
// FISC_PROOF_VAULT=<C…> resumes with an existing vault; FISC_INVEST_PROOF=<file> uses a proof made
// elsewhere (.github/workflows/prove-demo.yml, since Groth16 needs Docker); FISC_SETUP_ONLY=1 stops after step 1.
import { fileURLToPath } from "node:url";
import { Address, BASE_FEE, Keypair, Operation, TransactionBuilder, contract, nativeToScVal, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { TESTNET, Vault, explorer } from "./vault.ts";
import { prove, readWindow, valueAtRisk } from "./risk.ts";
import { BLEND_ADAPTER } from "./risk-config.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const server = new rpc.Server(TESTNET.rpcUrl, { timeout: 60_000 });
const payer = Keypair.fromSecret(process.env.FEE_PAYER_SECRET!);
const d = JSON.parse(readFileSync(`${root}deployments/testnet.json`, "utf8"));
// The savings vault's current risk check: the evenly spaced gate and the guest that requires it.
const risk = JSON.parse(readFileSync(`${root}deployments/testnet-risk-v2.json`, "utf8"));
const GATE: string = risk.gate ?? risk.gate_id ?? risk.contracts?.gate;
const VERIFIER = "CBZOGM7KYSSPZFLM3BX2OQMERQOJIVWLNWJK6V2ZBEJ6KY5R6BXQAZYX";
const IMAGE_ID: string = risk.image_id;
const TOKEN: string = d.lending_token;
const D = 10_000_000n;
const AMOUNT = 100n * D, LIMIT_BPS = 50, LAG = 12;
const txs: Record<string, string> = {};

async function submit(op: xdr.Operation) {
  let tx = new TransactionBuilder(await server.getAccount(payer.publicKey()), { fee: BASE_FEE, networkPassphrase: TESTNET.networkPassphrase }).addOperation(op).setTimeout(120).build();
  tx = await server.prepareTransaction(tx);
  tx.sign(payer);
  const s = await server.sendTransaction(tx);
  if (s.status === "ERROR" || s.status === "TRY_AGAIN_LATER") throw new Error(`${s.hash} ${s.status}`);
  const r = await server.pollTransaction(s.hash, { attempts: 90, sleepStrategy: () => 2_000 });
  if (r.status !== "SUCCESS") throw new Error(`${s.hash} ${r.status}`);
  return { hash: s.hash, result: (r as rpc.Api.GetSuccessfulTransactionResponse).returnValue };
}
const client = async (id: string, kp = payer) =>
  (await contract.Client.from({ contractId: id, rpcUrl: TESTNET.rpcUrl, networkPassphrase: TESTNET.networkPassphrase, publicKey: kp.publicKey(), ...contract.basicNodeSigner(kp, TESTNET.networkPassphrase) })) as any;
const sent = async (t: any) => (await t.signAndSend()).sendTransactionResponse?.hash as string;
/**
 * A negative test: passes only if the call is refused with exactly `expected`
 * (for example "Error(Contract, #27)"). It stops the demo if the call is
 * accepted, or fails for any other reason (an RPC outage, a missing account,
 * a different contract error), so the output never claims a refusal it did not see.
 */
async function refused(what: string, expected: string, t: Promise<any>) {
  let detail: string;
  try {
    const tx = await t;
    if (!(tx.simulation && rpc.Api.isSimulationError(tx.simulation))) throw new Error(`FAILED: ${what} was ALLOWED (expected ${expected})`);
    detail = String(tx.simulation.error);
  } catch (e) {
    const m = String((e as Error)?.message ?? e);
    if (m.startsWith("FAILED:")) throw e;
    detail = m;
  }
  const got = detail.match(/Error\([^)]*\)/)?.[0];
  if (got !== expected) throw new Error(`FAILED: ${what}: expected ${expected}, got ${got ?? detail.split("\n")[0].slice(0, 160)}`);
  console.log(`refused as expected: ${what} (${got})`);
}

let id = process.env.FISC_PROOF_VAULT;
const agentKp = process.env.FISC_PROOF_AGENT ? Keypair.fromSecret(process.env.FISC_PROOF_AGENT) : Keypair.random();
if (!id) {
  await fetch(`https://friendbot.stellar.org/?addr=${agentKp.publicKey()}`);
  const wasm = readFileSync(`${root}target/wasm32v1-none/release/fisc_vault.wasm`);
  await submit(Operation.uploadContractWasm({ wasm })).then((r) => (txs.upload = r.hash)).catch(() => {});
  const now = BigInt(Math.floor(Date.now() / 1000));
  const created = await submit(
    Operation.createCustomContract({
      address: new Address(payer.publicKey()),
      wasmHash: createHash("sha256").update(wasm).digest(),
      salt: randomBytes(32),
      constructorArgs: [
        nativeToScVal(payer.publicKey(), { type: "address" }),
        nativeToScVal(agentKp.publicKey(), { type: "address" }),
        nativeToScVal(now + 7n * 86_400n, { type: "u64" }),
        nativeToScVal(payer.publicKey(), { type: "address" }),
        nativeToScVal(TOKEN, { type: "address" }),
        nativeToScVal({ per_payment_cap: 10n * D, daily_cap: 20n * D, cash_buffer: 0n }, { type: { per_payment_cap: ["symbol", "i128"], daily_cap: ["symbol", "i128"], cash_buffer: ["symbol", "i128"] } }),
      ],
    }),
  );
  id = scValToNative(created.result!) as string;
  txs.create = created.hash;
  const tok = await client(TOKEN);
  txs.fund = await sent(await tok.transfer({ from: payer.publicKey(), to: id, amount: 200n * D }));
  const owner = await client(id);
  txs.allow_blend = await sent(await owner.set_target({ target: BLEND_ADAPTER, allowed: true }));
  // Before a policy exists the vault invests nothing at all.
  await refused("investing before the owners set a risk policy", "Error(Contract, #22)", (await client(id, agentKp)).propose_invest({ target: BLEND_ADAPTER, amount: AMOUNT, var: 0n, seal: Buffer.alloc(260) }));
  txs.set_risk = await sent(await owner.set_risk({ risk: { prices: GATE, verifier: VERIFIER, image_id: Buffer.from(IMAGE_ID, "hex"), limit_bps: LIMIT_BPS, lag: LAG } }));
  console.log(`vault ${id}, agent ${agentKp.publicKey()} (secret kept only for a resume: FISC_PROOF_AGENT)`);
  writeFileSync(`${root}../.proof-agent`, agentKp.secret());
}
if (process.env.FISC_SETUP_ONLY) {
  writeFileSync(`${root}../.proof-vault`, id);
  console.log(Object.entries(txs).map(([k, h]) => `${k}: ${explorer(h)}`).join("\n"));
  process.exit(0);
}

// 2. Fresh prices on chain.
// A proof made elsewhere (FISC_INVEST_PROOF) rests on the window as it is now: recording again would change it.
if (!process.env.FISC_INVEST_PROOF) txs.record = await sent(await (await client(GATE)).record());
const w = await readWindow(GATE);
const v = valueAtRisk(w, AMOUNT, LAG);
console.log(`window ${w.length} prices, newest ${new Date(Number(w.at(-1)!.ts) * 1000).toISOString()}; value at risk on ${AMOUNT / D}: ${Number(v) / 1e7}`);

// 3. Refusals the agent key cannot get past.
const agent = await client(id, agentKp);
// Every negative test below must reach the check it is about, not the spare-cash cap
// (#20): keep at least twice the test amount in the vault, so 100 is still spare after
// the 100 is invested and the reuse test reaches the spent-proof check (#26).
{
  const bal = BigInt((await (await client(id)).balance()).result);
  if (bal < 2n * AMOUNT) txs.top_up = await sent(await (await client(TOKEN)).transfer({ from: payer.publicKey(), to: id, amount: 2n * AMOUNT - bal }));
}
// The verifier's own error #0: the pairing check fails (a well-formed seal that proves nothing).
await refused("investing with a made-up proof", "Error(Contract, #0)", agent.propose_invest({ target: BLEND_ADAPTER, amount: AMOUNT, var: v, seal: Buffer.concat([Buffer.from("2f34b762", "hex"), Buffer.alloc(256)]) }));
await refused("claiming a value at risk over the limit", "Error(Contract, #25)", agent.propose_invest({ target: BLEND_ADAPTER, amount: AMOUNT, var: (AMOUNT * BigInt(LIMIT_BPS)) / 10_000n + 1n, seal: Buffer.alloc(260) }));

// 4. The real proof.
const t0 = Date.now();
const proof = process.env.FISC_INVEST_PROOF ? JSON.parse(readFileSync(process.env.FISC_INVEST_PROOF, "utf8")) : prove(w, AMOUNT, LIMIT_BPS, LAG);
writeFileSync(`${root}../.proof-invest.json`, JSON.stringify(proof));
console.log(`Groth16 proof in ${Math.round((Date.now() - t0) / 1000)} s, var ${proof.var}`);
const seal = Buffer.from(proof.seal, "hex");
const forged = Buffer.from(seal); forged[40] ^= 1;
// Before the real proposal: the vault refuses a spent proof (#26) before it asks the verifier,
// so a forged copy must be tried while the proof is still unspent to reach the verifier at all.
// One flipped bit leaves a point off the curve, which the host's BN254 check refuses.
await refused("a valid proof with one bit flipped", "Error(Crypto, InvalidInput)", agent.propose_invest({ target: BLEND_ADAPTER, amount: AMOUNT, var: BigInt(proof.var), seal: forged }));
// The same valid seal for another amount the vault could afford: the journal it rebuilds
// differs, so the pairing check fails. (Twice the amount is refused earlier, as over the spare cash.)
await refused("proposing a different amount than the one proven", "Error(Contract, #0)", agent.propose_invest({ target: BLEND_ADAPTER, amount: AMOUNT / 2n, var: BigInt(proof.var), seal }));
// The agent only proposes; the proof is checked and spent now, and nothing moves.
const proposed = await agent.propose_invest({ target: BLEND_ADAPTER, amount: AMOUNT, var: BigInt(proof.var), seal });
const investId = Number(proposed.result);
txs.propose = await sent(proposed);
const owner = await client(id);
console.log(`proposed investment #${investId} with the proof: ${explorer(txs.propose)}; vault still holds ${Number((await owner.balance()).result) / 1e7}`);
await refused("a second proposal while one waits", "Error(Contract, #27)", agent.propose_invest({ target: BLEND_ADAPTER, amount: AMOUNT, var: BigInt(proof.var), seal }));
// Simulation does not check signatures: approving needs the owner's, which the agent's key cannot give.
const selfApprove = await agent.approve_invest({ id: investId });
console.log(`the agent approving its own proposal needs a signature from ${selfApprove.needsNonInvokerSigningBy().join(", ") || "the owner (auth entry)"}, not the agent`);
// The owner approves: now the money moves.
txs.invest = await sent(await owner.approve_invest({ id: investId }));
console.log(`owner approved: invested ${AMOUNT / D} in Blend: ${explorer(txs.invest)}`);
await refused("reusing the same proof", "Error(Contract, #26)", agent.propose_invest({ target: BLEND_ADAPTER, amount: AMOUNT, var: BigInt(proof.var), seal }));

// 5. Bring it home: no proof, since that only lowers risk.
const vault = await Vault.connect(id);
const pos = (await vault.positions()).find((p) => p.target === BLEND_ADAPTER)?.amount ?? 0n;
txs.recall = await sent(await agent.recall({ caller: agentKp.publicKey(), target: BLEND_ADAPTER, amount: pos }));
console.log(`recalled ${Number(pos) / 1e7}; vault holds ${Number(await vault.balance()) / 1e7}`);
for (const [k, h] of Object.entries(txs)) console.log(`${k}: ${explorer(h)}`);
const out = `${root}deployments/testnet-proof-invest.json`;
writeFileSync(out, JSON.stringify({ vault: id, agent: agentKp.publicKey(), prices: GATE, verifier: VERIFIER, image_id: IMAGE_ID, limit_bps: LIMIT_BPS, lag: LAG, amount: "100", var: (Number(proof.var) / 1e7).toString(), journal: proof.journal, transactions: txs }, null, 2) + "\n");
