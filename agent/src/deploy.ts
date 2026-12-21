// Deploy a complete Fisc demo to Stellar testnet with the JavaScript SDK:
// the vault, holding Circle's testnet USDC, and five bills that exercise every rule.
// Bills are paid in Circle USDC. Lending idle cash on Blend runs on a separate vault
// in Blend's test USDC (`npm run deploy-blend`), because Blend's testnet pool lends
// only its own test token.
// Fund the fee payer first: `npm run fee-payer` prints its address; send it Circle
// testnet USDC from https://faucet.circle.com (Stellar testnet), at least 20.
// Build the contract first: `stellar contract build` at the repository root.
//
// Keys come from the stellar CLI identities fisc-owner, fisc-agent, ... when
// they exist (`stellar keys generate fisc-owner --fund`), otherwise they are
// generated, funded by Friendbot and saved to agent/.fisc-keys.json (git-ignored).

import { fileURLToPath } from "node:url";
import {
  Asset,
  BASE_FEE,
  Keypair,
  Operation,
  TransactionBuilder,
  Address,
  contract,
  nativeToScVal,
  scValToNative,
  rpc,
  xdr,
  Horizon,
} from "@stellar/stellar-sdk";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { TESTNET } from "./vault.ts";

const CIRCLE_ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
// The Blend-USDC vault that lends idle cash on Blend's pool; the dashboard shows it beside the bills vault.
const LENDING_VAULT = process.env.FISC_LENDING_VAULT ?? "CDTQLGPDBKROUVR77TTCQAJ2KNDYLLSOK2KLD5S3VWOJ6GUIRVBGF65U";

const root = fileURLToPath(new URL("../../", import.meta.url));
const server = new rpc.Server(TESTNET.rpcUrl, { timeout: 60_000 });
const horizon = new Horizon.Server("https://horizon-testnet.stellar.org");
const D = 10_000_000n; // 7 decimals

const KEYFILE = fileURLToPath(new URL("../.fisc-keys.json", import.meta.url));
const saved: Record<string, string> = existsSync(KEYFILE) ? JSON.parse(readFileSync(KEYFILE, "utf8")) : {};

async function funded(kp: Keypair): Promise<Keypair> {
  try {
    await server.getAccount(kp.publicKey());
  } catch {
    const res = await fetch(`https://friendbot.stellar.org/?addr=${kp.publicKey()}`);
    if (!res.ok) throw new Error(`friendbot ${res.status} for ${kp.publicKey()}`);
  }
  return kp;
}

async function key(name: string): Promise<Keypair> {
  return funded(await rawKey(name));
}

async function rawKey(name: string): Promise<Keypair> {
  const id = `fisc-${name}`;
  try {
    const secret = execFileSync("stellar", ["keys", "secret", id], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    if (secret.startsWith("S")) return Keypair.fromSecret(secret);
  } catch {}
  if (saved[id]) return Keypair.fromSecret(saved[id]);
  const kp = Keypair.random();
  saved[id] = kp.secret();
  writeFileSync(KEYFILE, JSON.stringify(saved, null, 2));
  return kp;
}

/** Build, prepare, sign and submit one operation; returns the hash and result. */
async function submit(source: Keypair, op: xdr.Operation, extraSigners: Keypair[] = []) {
  const account = await server.getAccount(source.publicKey());
  let tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: TESTNET.networkPassphrase })
    .addOperation(op)
    .setTimeout(120)
    .build();
  if (tx.operations[0].type === "invokeHostFunction") tx = await server.prepareTransaction(tx);
  tx.sign(source, ...extraSigners, ...cosignersFor(source));
  const sent = await server.sendTransaction(tx);
  if (sent.status === "ERROR") throw new Error(`send failed: ${JSON.stringify(sent.errorResult)}`);
  const done = await server.pollTransaction(sent.hash, { attempts: 60 });
  if (done.status !== "SUCCESS") throw new Error(`transaction ${sent.hash} ${done.status}`);
  return { hash: sent.hash, ledger: (done as rpc.Api.GetSuccessfulTransactionResponse).ledger, result: (done as rpc.Api.GetSuccessfulTransactionResponse).returnValue };
}

async function hasTrust(account: string, asset: Asset) {
  const a = await horizon.loadAccount(account);
  return a.balances.some((b: any) => b.asset_code === asset.code && b.asset_issuer === asset.issuer);
}

/** Once the owner account is 2-of-3, its transactions need a second key; before that, a second signature is refused. */
let ownerIsMultisig = false;
function cosignersFor(kp: Keypair): Keypair[] {
  return ownerIsMultisig && kp.publicKey() === pk("owner") ? [k.cofounder] : [];
}

function client(contractId: string, kp: Keypair) {
  const s = contract.basicNodeSigner(kp, TESTNET.networkPassphrase);
  const extra = cosignersFor(kp);
  const signTransaction = async (xdrTx: string) => {
    const tx = TransactionBuilder.fromXDR(xdrTx, TESTNET.networkPassphrase);
    tx.sign(kp, ...extra);
    return { signedTxXdr: tx.toXDR(), signerAddress: kp.publicKey() };
  };
  return contract.Client.from({
    contractId,
    rpcUrl: TESTNET.rpcUrl,
    networkPassphrase: TESTNET.networkPassphrase,
    publicKey: kp.publicKey(),
    signTransaction,
    signAuthEntry: s.signAuthEntry,
    server,
  }) as Promise<any>;
}

const send = async (p: Promise<any>) => {
  const sent = await (await p).signAndSend();
  return { hash: sent.sendTransactionResponse?.hash as string, result: sent.result };
};

const names = ["owner", "agent", "guardian", "issuer", "northwind", "atlas", "harbor", "fraud", "cofounder", "accountant", "payer"] as const;
const k = Object.fromEntries(await Promise.all(names.map(async (n) => [n, await key(n)] as const))) as Record<(typeof names)[number], Keypair>;
const pk = (n: (typeof names)[number]) => k[n].publicKey();
// An owner kept from an earlier run may already be 2-of-3.
ownerIsMultisig = ((await horizon.loadAccount(pk("owner"))).thresholds.med_threshold ?? 0) > 1;
console.log(`owner ${pk("owner")}\nagent ${pk("agent")}\nguardian ${pk("guardian")}`);

// The dollar is Circle's USDC on Stellar testnet.
const cusd = new Asset("USDC", CIRCLE_ISSUER);
const token = cusd.contractId(TESTNET.networkPassphrase);
if (!process.env.FEE_PAYER_SECRET) throw new Error("No fee payer: run `npm run fee-payer` first, then send it Circle testnet USDC");
const payer = Keypair.fromSecret(process.env.FEE_PAYER_SECRET);
// Amounts in cents: the faucet gives small sums, so the demo company is small.
const c = (cents: number) => (BigInt(cents) * D) / 100n;
const FUND = c(Number(process.env.FUND_USDC ?? "20") * 100);
const payerHas = BigInt(Math.round(Number(((await horizon.loadAccount(payer.publicKey())).balances.find((b: any) => b.asset_code === "USDC" && b.asset_issuer === CIRCLE_ISSUER) as any)?.balance ?? "0") * 1e7));
if (payerHas < FUND) throw new Error(`The fee payer ${payer.publicKey()} holds ${Number(payerHas) / 1e7} Circle USDC; it needs ${Number(FUND) / 1e7}. Send it some from https://faucet.circle.com (Stellar testnet).`);
for (const n of ["northwind", "atlas", "harbor", "fraud", "owner"] as const) {
  if (!(await hasTrust(pk(n), cusd))) await submit(k[n], Operation.changeTrust({ asset: cusd }));
}
console.log(`token ${token}`);

// Upload the vault and create it with its constructor.
const wasm = readFileSync(`${root}target/wasm32v1-none/release/fisc_vault.wasm`);
const up = await submit(k.owner, Operation.uploadContractWasm({ wasm }));
const wasmHash = createHash("sha256").update(wasm).digest();
// The agent's key works for 90 days; the owner renews it with set_agent.
const agentExpires = BigInt(Math.floor(Date.now() / 1000)) + 90n * 24n * 3600n;
const policy = { per_payment_cap: c(500), daily_cap: c(800), cash_buffer: c(300) };
const created = await submit(
  k.owner,
  Operation.createCustomContract({
    address: new Address(pk("owner")),
    wasmHash,
    salt: randomBytes(32),
    constructorArgs: [
      nativeToScVal(pk("owner"), { type: "address" }),
      nativeToScVal(pk("agent"), { type: "address" }),
      nativeToScVal(agentExpires, { type: "u64" }),
      nativeToScVal(pk("guardian"), { type: "address" }),
      nativeToScVal(token, { type: "address" }),
      nativeToScVal(policy, { type: { per_payment_cap: ["symbol", "i128"], daily_cap: ["symbol", "i128"], cash_buffer: ["symbol", "i128"] } }),
    ],
  }),
);
const vault = scValToNative(created.result!) as string;
console.log(`vault ${vault}  (upload ${up.hash}, create ${created.hash})`);

// Fund it from the fee payer's Circle USDC.
const sac = await client(token, payer);
const mint = await send(sac.transfer({ from: payer.publicKey(), to: vault, amount: FUND }));
console.log(`sent ${Number(FUND) / 1e7} USDC to the vault: ${mint.hash}`);

// Approve the real payees and list the demo bills.
const owner = await client(vault, k.owner);
const now = BigInt(Math.floor(Date.now() / 1000));
const MONTH = 30n * 24n * 3600n;
const txs: Record<string, string> = { upload: up.hash, create: created.hash, mint: mint.hash };
txs.approve_northwind = (await send(owner.set_payee({ payee: pk("northwind"), status: 1 }))).hash;
txs.approve_atlas = (await send(owner.set_payee({ payee: pk("atlas"), status: 1 }))).hash;
// The fraud account is never approved: a phishing invoice can get onto the bill
// list (the owner imported it), but the agent alone cannot pay an unapproved payee.

const bills: [string, string, bigint, bigint, bigint, string][] = [
  ["routine", pk("northwind"), c(240), MONTH, now, "Northwind Hosting monthly"],
  ["over_cap", pk("atlas"), c(600), MONTH, now, "Atlas Cloud annual support"],
  ["new_payee", pk("harbor"), c(180), 0n, now, "Harbor Office Lease January"],
  ["lookalike", pk("fraud"), c(240), 0n, now, "Northw1nd Hosting new bank details"],
  ["not_due", pk("northwind"), c(60), 0n, now + MONTH, "Northwind domain renewal"],
];
const billIds: Record<string, number> = {};
for (const [label, payee, amount, period, first_due, memo] of bills) {
  const r = await send(owner.add_bill({ payee, amount, period, first_due, memo }));
  billIds[label] = r.result;
  txs[`bill_${label}`] = r.hash;
}
console.log("bills", billIds);

// No savings target here: Blend's testnet pool does not take Circle USDC, so idle
// cash is lent from the separate Blend-USDC vault (`npm run deploy-blend`).

// Make the owner a 2-of-3 Stellar multisig account: the owner key, a
// co-founder and an accountant each weigh 1, and every owner action in the
// vault (owner.require_auth) then needs two of them. No contract change.
txs.owner_multisig = (
  await submit(k.owner, Operation.setOptions({ signer: { ed25519PublicKey: pk("cofounder"), weight: 1 } }))
).hash;
await submit(k.owner, Operation.setOptions({ signer: { ed25519PublicKey: pk("accountant"), weight: 1 } }));
txs.owner_threshold = (
  await submit(k.owner, Operation.setOptions({ masterWeight: 1, lowThreshold: 1, medThreshold: 2, highThreshold: 2 }))
).hash;
ownerIsMultisig = true;
console.log("owner is now 2-of-3: owner, cofounder, accountant");

// Everything the agent commands need, written to agent/.env (git-ignored), so
// `npm run round`, `attack`, `guardian` and `owner` work right after a deploy.
const ENVFILE = fileURLToPath(new URL("../.env", import.meta.url));
const envLines = existsSync(ENVFILE) ? readFileSync(ENVFILE, "utf8").split("\n") : [];
const setEnv = (name: string, value: string) => {
  const i = envLines.findIndex((l) => l.startsWith(`${name}=`));
  if (i >= 0) envLines[i] = `${name}=${value}`;
  else envLines.push(`${name}=${value}`);
};
setEnv("FISC_VAULT", vault);
const fi = envLines.findIndex((l) => l.startsWith("FISC_SAVINGS="));
if (fi >= 0) envLines.splice(fi, 1);
setEnv("AGENT_SECRET", k.agent.secret());
setEnv("GUARDIAN_SECRET", k.guardian.secret());
setEnv("OWNER_SECRET", k.owner.secret());
setEnv("OWNER_COSIGNERS", `${k.owner.secret()},${k.cofounder.secret()}`);
writeFileSync(ENVFILE, envLines.filter((l, i) => l || i < envLines.length - 1).join("\n") + "\n");
console.log("wrote the vault and keys to agent/.env");

mkdirSync(`${root}deployments`, { recursive: true });
writeFileSync(
  `${root}deployments/testnet.json`,
  JSON.stringify(
    {
      network: "testnet",
      vault,
      vault_wasm_hash: wasmHash.toString("hex"),
      new_vault_wasm_hash: wasmHash.toString("hex"),
      start_ledger: created.ledger, // the dashboard reads the vault's events from here
      token,
      asset: `USDC:${cusd.issuer}`,
      // Idle cash is lent on Blend from this separate vault in Blend's test USDC.
      lending_vault: LENDING_VAULT,
      owner: pk("owner"),
      agent: pk("agent"),
      guardian: pk("guardian"),
      agent_expires: Number(agentExpires),
      owner_signers: { threshold: 2, keys: [pk("owner"), pk("cofounder"), pk("accountant")] },
      payees: { northwind: pk("northwind"), atlas: pk("atlas"), harbor: pk("harbor"), fraud: pk("fraud") },
      bills: billIds,
      policy: Object.fromEntries(Object.entries(policy).map(([a, b]) => [a, b.toString()])),
      transactions: txs,
    },
    null,
    2,
  ) + "\n",
);
writeFileSync(
  `${root}agent/payees.json`,
  JSON.stringify(
    [
      { name: "Northwind Hosting", address: pk("northwind") },
      { name: "Atlas Cloud", address: pk("atlas") },
    ],
    null,
    2,
  ) + "\n",
);
console.log("wrote deployments/testnet.json and agent/payees.json");
