// Live check that a rejection settles the bill's due date (vault code with the fix):
// uploads the vault code, creates a vault, the agent proposes a bill, the guardian
// rejects it, and the agent's second attempt is refused. Records the code hash as
// the one new vaults use. Needs FEE_PAYER_SECRET (it acts as owner and guardian).
import { fileURLToPath } from "node:url";
import { Address, BASE_FEE, Keypair, Operation, TransactionBuilder, nativeToScVal, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { TESTNET, Vault, explorer } from "./vault.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const server = new rpc.Server(TESTNET.rpcUrl, { timeout: 60_000 });
const payer = Keypair.fromSecret(process.env.FEE_PAYER_SECRET!);
const d = JSON.parse(readFileSync(`${root}deployments/testnet.json`, "utf8"));
async function submit(op: xdr.Operation) {
  let tx = new TransactionBuilder(await server.getAccount(payer.publicKey()), { fee: BASE_FEE, networkPassphrase: TESTNET.networkPassphrase }).addOperation(op).setTimeout(120).build();
  tx = await server.prepareTransaction(tx);
  tx.sign(payer);
  const s = await server.sendTransaction(tx);
  const r = await server.pollTransaction(s.hash, { attempts: 60 });
  if (r.status !== "SUCCESS") throw new Error(`${s.hash} ${r.status}`);
  return { hash: s.hash, result: (r as rpc.Api.GetSuccessfulTransactionResponse).returnValue };
}
const out: Record<string, string> = {};
const wasm = readFileSync(`${root}target/wasm32v1-none/release/fisc_vault.wasm`);
const wasmHash = createHash("sha256").update(wasm).digest();
out.upload = (await submit(Operation.uploadContractWasm({ wasm })).catch(() => ({ hash: "already uploaded" }))).hash;

const agent = Keypair.random();
await fetch(`https://friendbot.stellar.org/?addr=${agent.publicKey()}`);
const now = BigInt(Math.floor(Date.now() / 1000));
const policy = { per_payment_cap: 10_000_000n, daily_cap: 20_000_000n, cash_buffer: 0n };
const created = await submit(
  Operation.createCustomContract({
    address: new Address(payer.publicKey()),
    wasmHash,
    salt: randomBytes(32),
    constructorArgs: [
      nativeToScVal(payer.publicKey(), { type: "address" }),
      nativeToScVal(agent.publicKey(), { type: "address" }),
      nativeToScVal(now + 86_400n, { type: "u64" }),
      nativeToScVal(payer.publicKey(), { type: "address" }),
      nativeToScVal(d.token, { type: "address" }),
      nativeToScVal(policy, { type: { per_payment_cap: ["symbol", "i128"], daily_cap: ["symbol", "i128"], cash_buffer: ["symbol", "i128"] } }),
    ],
  }),
);
const id = scValToNative(created.result!) as string;
out.create = created.hash;
const owner = await Vault.connect(id, payer.secret());
const bot = await Vault.connect(id, agent.secret());
// A monthly bill to a payee the owners never approved: the agent must propose it.
const payee = Keypair.random().publicKey();
const added = await owner.addBill(payee, 1_000_000n, 30n * 86_400n, now, "Unknown vendor, monthly");
out.add_bill = added.hash;
const billId = Number(added.result);
const p = await bot.propose(billId, "new_payee");
out.propose = p.hash;
out.reject = (await owner.reject(Number(p.result))).hash;
const b = (await owner.bills()).find((x) => x.id === billId)!;
let again = "";
try {
  await bot.propose(billId, "new_payee");
  again = "UNEXPECTED: proposed again";
} catch (e) {
  again = (e as Error).message.match(/Error\(Contract, #\d+\)/)?.[0] ?? (e as Error).message.split("\n")[0];
}
console.log(`vault ${id}\nproposal #${p.result} rejected; bill now due ${b.next_due} (was ${now}, +30 days: ${b.next_due === now + 30n * 86_400n})\nsecond proposal: ${again}`);
for (const [k, h] of Object.entries(out)) console.log(`${k}: ${h.length === 64 ? explorer(h) : h}`);
d.new_vault_wasm_hash = wasmHash.toString("hex");
d.reject_settles = { vault: id, ...out, second_proposal: again };
writeFileSync(`${root}deployments/testnet.json`, JSON.stringify(d, null, 2) + "\n");
