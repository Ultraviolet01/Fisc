// Replace the live company's bills vault with a fresh one on the newest vault code.
// A deployed vault keeps its code, so moving to new code means a new vault:
//
//   1. create it from new_vault_wasm_hash, owned by the same 2-of-3 council from its first moment;
//   2. the council votes in its name, payees and bills (propose, approve, execute: three transactions each);
//   3. the council moves the old vault's cash across, renames the old vault and ends its agent key.
//
// The old vault stays on chain with its history. Writes deployments/testnet.json. Resumable:
// what is done is kept in deployments/testnet-bills-v2.json, so a second run continues.
// Usage: npm run new-bills-vault   (FEE_PAYER_SECRET, and the members' keys in agent/.fisc-keys.json)

import { fileURLToPath } from "node:url";
import { Address, BASE_FEE, Keypair, Operation, TransactionBuilder, nativeToScVal, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { Council, type Action } from "./council.ts";
import { TESTNET, Vault, codeHash } from "./vault.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const MAIN = `${root}deployments/testnet.json`, STATE = `${root}deployments/testnet-bills-v2.json`;
const d = JSON.parse(readFileSync(MAIN, "utf8"));
const D = 10_000_000n, DAY = 86_400n;
const server = new rpc.Server(TESTNET.rpcUrl, { timeout: 60_000 });
const payer = Keypair.fromSecret(process.env.FEE_PAYER_SECRET!);
const keys = JSON.parse(readFileSync(fileURLToPath(new URL("../.fisc-keys.json", import.meta.url)), "utf8"));
const [ceo, cofounder] = ["ceo", "cofounder"].map((m) => Keypair.fromSecret(keys[`fisc-${m}`]));
const council = new Council(d.owner);

type Step = { propose?: string; id?: number; approve?: string; execute?: string };
const state: { network: string; vault?: string; previous: string; wasm_hash: string; create?: string; start_ledger?: number; agent_expires?: number; now?: number; steps: Record<string, Step> } = existsSync(STATE)
  ? JSON.parse(readFileSync(STATE, "utf8"))
  : { network: "testnet", previous: d.vault, wasm_hash: d.new_vault_wasm_hash, steps: {} };
const save = () => writeFileSync(STATE, JSON.stringify(state, null, 2) + "\n");
const old = state.previous;

const addr = (a: string) => nativeToScVal(a, { type: "address" });
const i128 = (v: bigint) => nativeToScVal(v, { type: "i128" });
const u64 = (v: bigint) => nativeToScVal(v, { type: "u64" });

if (!state.vault) {
  state.now = Math.floor(Date.now() / 1000);
  state.agent_expires = state.now + 90 * 86_400;
  const policy = Object.fromEntries(Object.entries(d.policy as Record<string, string>).map(([k, v]) => [k, BigInt(v)]));
  const op = Operation.createCustomContract({
    address: new Address(payer.publicKey()),
    wasmHash: Buffer.from(state.wasm_hash, "hex"),
    salt: randomBytes(32),
    constructorArgs: [addr(d.owner), addr(d.agent), u64(BigInt(state.agent_expires)), addr(d.guardian), addr(d.token),
      nativeToScVal(policy, { type: { per_payment_cap: ["symbol", "i128"], daily_cap: ["symbol", "i128"], cash_buffer: ["symbol", "i128"] } })],
  });
  const tx = await server.prepareTransaction(new TransactionBuilder(await server.getAccount(payer.publicKey()), { fee: BASE_FEE, networkPassphrase: TESTNET.networkPassphrase }).addOperation(op).setTimeout(120).build());
  tx.sign(payer);
  const sent = await server.sendTransaction(tx);
  const done = await server.pollTransaction(sent.hash, { attempts: 60 });
  if (done.status !== "SUCCESS") throw new Error(`create ${sent.hash} ${done.status}`);
  state.vault = scValToNative((done as rpc.Api.GetSuccessfulTransactionResponse).returnValue!) as string;
  state.create = sent.hash;
  state.start_ledger = (done as rpc.Api.GetSuccessfulTransactionResponse).ledger;
  save();
  console.log(`vault ${state.vault} (${sent.hash})`);
}
const vault = state.vault!, now = BigInt(state.now!);
if ((await codeHash(vault)) !== state.wasm_hash) throw new Error("the new vault does not run the newest code");

const call = (target: string, fn: string, args: xdr.ScVal[]): Action => ({ call: { target, fn, args } });
const bill = (payee: string, amount: bigint, period: bigint, due: bigint, memo: string) => call(vault, "add_bill", [addr(payee), i128(amount), u64(period), u64(due), xdr.ScVal.scvString(memo)]);
const name = (v: string, n: string) => call(d.profile, "set_name", [addr(v), xdr.ScVal.scvString(n)]);
const cash = await (await Vault.connect(old)).balance();

// In this order: the bills are numbered 1 to 4, and the old vault is closed only once the new one is ready.
const plan: [string, Action, string][] = [
  ["name", name(vault, "Orbit Studio"), 'Name the new bills vault "Orbit Studio"'],
  ["approve_northwind", call(vault, "set_payee", [addr(d.payees.northwind), xdr.ScVal.scvU32(1)]), "New bills vault: approve payee Northwind"],
  ["approve_atlas", call(vault, "set_payee", [addr(d.payees.atlas), xdr.ScVal.scvU32(1)]), "New bills vault: approve payee Atlas"],
  ["bill_routine", bill(d.payees.northwind, 24_000_000n, 30n * DAY, now, "Northwind Hosting monthly"), "New bills vault: list Northwind Hosting monthly, 2.40"],
  ["bill_over_cap", bill(d.payees.atlas, 6n * D, 365n * DAY, now, "Atlas Cloud annual support"), "New bills vault: list Atlas Cloud annual support, 6.00"],
  ["bill_lookalike", bill(d.payees.fraud, 24_000_000n, 0n, now, "Northw1nd Hosting new bank details"), "New bills vault: list Northw1nd Hosting, 2.40"],
  ["bill_not_due", bill(d.payees.northwind, 6_000_000n, 0n, now + 30n * DAY, "Northwind domain renewal"), "New bills vault: list Northwind domain renewal, 0.60"],
  ["move_cash", call(old, "withdraw", [addr(vault), i128(cash)]), "Move the old bills vault's cash to the new one"],
  ["rename_old", name(old, "Orbit Studio (first vault, retired)"), "Rename the old bills vault as retired"],
  ["end_old_agent_key", call(old, "set_agent", [addr(d.agent), u64(now)]), "End the agent's key on the old bills vault"],
];

// Three signers, three queues: each step is approved once proposed and executed once approved, in order.
const ready = <T,>() => { let ok!: (v: T) => void, no!: (e: unknown) => void; const p = new Promise<T>((a, b) => { ok = a; no = b; }); p.catch(() => {}); return { p, ok, no }; };
const gates = plan.map(() => ({ proposed: ready<number>(), approved: ready<number>() }));
await Promise.all([
  (async () => {
    for (const [i, [k, action, memo]] of plan.entries()) {
      const s = (state.steps[k] ??= {});
      try {
        if (!s.propose) { const r = await council.propose(ceo, action, memo); s.propose = r.hash; s.id = Number(r.result); save(); }
        gates[i].proposed.ok(s.id!);
      } catch (e) { gates.slice(i).forEach((g) => g.proposed.no(e)); throw e; }
    }
  })(),
  (async () => {
    for (const [i, [k]] of plan.entries()) {
      try {
        const id = await gates[i].proposed.p;
        const s = state.steps[k];
        if (!s.approve) { s.approve = (await council.approve(cofounder, id)).hash; save(); }
        gates[i].approved.ok(id);
      } catch (e) { gates.slice(i).forEach((g) => g.approved.no(e)); throw e; }
    }
  })(),
  (async () => {
    for (const [i, [k, , memo]] of plan.entries()) {
      const id = await gates[i].approved.p;
      const s = state.steps[k];
      if (!s.execute) { s.execute = (await council.execute(payer, id)).hash; save(); console.log(`#${id} ${memo}: ${s.execute}`); }
    }
  })(),
]);

// Read it all back before pointing anything at it.
const [n, o] = await Promise.all([Vault.connect(vault), Vault.connect(old)]);
const [owner, agent, bills, balance, left, oldExpires] = await Promise.all([n.owner(), n.agent(), n.bills(), n.balance(), o.balance(), o.agentExpires()]);
const bad = [owner !== d.owner && "owner", agent !== d.agent && "agent", bills.length !== 4 && "bills", balance === 0n && "no cash", left !== 0n && "cash left behind", oldExpires > BigInt(Math.floor(Date.now() / 1000)) && "old agent key still live"].filter(Boolean);
if (bad.length) throw new Error(`not switched: ${bad.join(", ")}`);

if (d.vault === old) {
  d.previous_vault = { vault: old, vault_wasm_hash: d.vault_wasm_hash, start_ledger: d.start_ledger, bills: d.bills, transactions: d.transactions, note: "The first bills vault, on the first build. Retired: its cash moved to the vault above and its agent key ended by council vote (deployments/testnet-bills-v2.json). It keeps its history." };
  Object.assign(d, { vault, vault_wasm_hash: state.wasm_hash, start_ledger: state.start_ledger, agent_expires: state.agent_expires, bills: { routine: 1, over_cap: 2, lookalike: 3, not_due: 4 } });
  d.transactions = { create: state.create, ...Object.fromEntries(Object.entries(state.steps).map(([k, s]) => [k, s.execute])) };
  writeFileSync(MAIN, JSON.stringify(d, null, 2) + "\n");
}
console.log(`live bills vault: ${vault}, ${Number(balance) / 1e7} USDC, ${bills.length} bills, owned by the council`);
