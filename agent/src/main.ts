// fisc-agent: `round` (pay what fits), `bot` (Telegram guardian),
// `read-invoice <file>` (Claude reads an invoice into a draft bill),
// `status`, and `attack` (a hijacked agent key against the live vault).

import { BLEND_ADAPTER } from "./risk-config.ts";
import { knownPayees, loadState, need, saveState } from "./config.ts";
import { readOwnPayments } from "./ownpay.ts";
import { review, readInvoice } from "./invoice.ts";
import { investRound, prepareProof, round } from "./round.ts";
import { defaultReviewer } from "./review.ts";
import { handle, replyText, runBot, status } from "./bot.ts";
import { attack } from "./attack.ts";
import { TESTNET, Vault, codeHash, explorer, refusal } from "./vault.ts";
import { Keypair } from "@stellar/stellar-sdk";
import { alertsFor } from "./telegram.ts";
import { KNOWN_VAULT_CODE, profileId, registeredVaults, vaultsToServe } from "./registry.ts";

const [cmd, arg, ...rest] = process.argv.slice(2);

/** "12.5" CUSD to stroops (7 decimals). */
const units = (v: string) => {
  if (!/^\d+(\.\d{1,7})?$/.test(v)) throw new Error(`bad amount ${v}`);
  const [w, f = ""] = v.split(".");
  return BigInt(w) * 10_000_000n + BigInt(f.padEnd(7, "0"));
};
const vaultId = () => need("FISC_VAULT");

try {
switch (cmd) {
  case "round": {
    if (arg !== "--all") {
      const vault = await Vault.connect(vaultId(), need("AGENT_SECRET"));
      alertsFor(vault.id);
      const historyUnread = !(await syncOwn(Keypair.fromSecret(need("AGENT_SECRET")).publicKey()));
      console.table(await round(vault, knownPayees(), { historyUnread, reviewer: defaultReviewer(), savings: process.env.FISC_SAVINGS }));
      break;
    }
    // Every registered vault that gave its agent role to this key (contracts/profile).
    // --bills: leave investing to the invest run, so no bill waits for a proof.
    const secret = need("AGENT_SECRET");
    const billsOnly = rest.includes("--bills");
    const main = process.env.FISC_VAULT;
    const serve = await served(Keypair.fromSecret(secret).publicKey(), main);
    const historyUnread = !(await syncOwn(Keypair.fromSecret(secret).publicKey()));
    await dailyKeepAlive(secret, serve, main).catch((e) => console.log(`keep-alive failed: ${(e as Error).message.split("\n")[0]}`));
    for (const id of serve.slice(0, Number(process.env.FISC_MAX_VAULTS ?? 25))) {
      console.log(`\n== vault ${id}`);
      try {
        const vault = await Vault.connect(id, secret);
        alertsFor(id);
        // The payee directory is the main company's; other vaults rely on the vault's own payee list.
        console.table(await round(vault, id === main ? knownPayees() : [], { reviewer: defaultReviewer(), savings: id === main ? process.env.FISC_SAVINGS : await savingsFor(vault), minMove: minMove(), billsOnly, historyUnread }));
      } catch (e) {
        console.log(`vault ${id} failed: ${(e as Error).message.split("\n")[0]}`);
      }
    }
    break;
  }
  case "prepare-proofs": {
    // The prover job (no secrets): for every vault the agent serves, run the treasury step's
    // checks read-only and prove any investment it would propose. Proofs go to FISC_PROOFS_OUT.
    const me = need("FISC_AGENT_ADDRESS");
    const main = process.env.FISC_VAULT;
    const serve = await served(me, main);
    for (const id of serve.slice(0, Number(process.env.FISC_MAX_VAULTS ?? 25))) {
      try {
        const vault = await Vault.connect(id);
        const savings = id === main ? process.env.FISC_SAVINGS : await savingsFor(vault);
        console.log(`== vault ${id}`);
        console.table(await prepareProof(vault, { savings, minMove: minMove() }));
      } catch (e) {
        console.log(`vault ${id} failed: ${(e as Error).message.split("\n")[0]}`);
      }
    }
    break;
  }
  case "invest": {
    // The invest run's agent job: propose what the prover job proved. Pays no bill.
    const secret = need("AGENT_SECRET");
    const main = process.env.FISC_VAULT;
    for (const id of (await served(Keypair.fromSecret(secret).publicKey(), main)).slice(0, Number(process.env.FISC_MAX_VAULTS ?? 25))) {
      console.log(`\n== vault ${id}`);
      try {
        const vault = await Vault.connect(id, secret);
        alertsFor(id);
        console.table(await investRound(vault, { savings: id === main ? process.env.FISC_SAVINGS : await savingsFor(vault), minMove: minMove() }));
      } catch (e) {
        console.log(`vault ${id} failed: ${(e as Error).message.split("\n")[0]}`);
      }
    }
    break;
  }
  case "keepalive": {
    // Renew (and if need be restore) the storage of every registered vault and the
    // contracts they rely on, now, and show each entry's time to live after.
    const secret = process.env.FEE_PAYER_SECRET ?? need("AGENT_SECRET");
    process.env.FISC_KEEPALIVE_NOW = "1";
    if (await dailyKeepAlive(secret, await registeredVaults(), process.env.FISC_VAULT)) process.exitCode = 1;
    break;
  }
  case "bot":
    await runBot(await Vault.connect(vaultId(), need("GUARDIAN_SECRET")), arg === "--once");
    break;
  case "guardian": // the bot's commands from a terminal: guardian /pause, /block G…, /reject 3
    console.log(replyText(await handle(await Vault.connect(vaultId(), need("GUARDIAN_SECRET")), [arg, ...rest].join(" "))));
    break;
  case "status":
    console.log(await status(await Vault.connect(vaultId())));
    break;
  case "review-bill": {
    // Claude's payment check alone, on sample bills: no keys, nothing on chain.
    const { readFileSync } = await import("node:fs");
    const { decide, Check } = await import("./guard.ts");
    const { reviewed, claudeReviewer } = await import("./review.ts");
    const cases = JSON.parse(readFileSync(arg ?? "examples/bills.json", "utf8"));
    const reviewer = claudeReviewer();
    for (const c of cases) {
      const bill = { ...c.bill, amount: units(c.bill.amount) };
      const hist = c.history.map(units);
      const before = decide(bill, Check.Ok, knownPayees(), hist);
      const after = await reviewed(before, bill, knownPayees(), hist, reviewer);
      console.log(JSON.stringify({ case: c.case, checks: before.action, after_claude: after.action, why: "detail" in after ? after.detail : after.reason }, null, 2));
    }
    break;
  }
  case "read-invoice": {
    if (!arg) throw new Error("usage: npm run read-invoice -- <invoice.pdf|png|jpg|txt>");
    const r = review(await readInvoice(arg), knownPayees());
    console.log(JSON.stringify(r, null, 2));
    break;
  }
  case "owner": {
    // The owner's own actions, signed with OWNER_SECRET. In production the
    // owner signs in a wallet; this is the same call from a terminal.
    // A multisig owner: OWNER_COSIGNERS="S…,S…" are the keys that meet its
    // threshold, and FEE_PAYER_SECRET pays for the transaction.
    const cosigners = (process.env.OWNER_COSIGNERS ?? "").split(",").filter(Boolean);
    const v = cosigners.length
      ? await Vault.connect(vaultId(), need("FEE_PAYER_SECRET"), cosigners)
      : await Vault.connect(vaultId(), need("OWNER_SECRET"));
    const [a, b, c, d] = rest;
    let r: { hash: string; result: unknown };
    switch (arg) {
      case "approve": r = await v.approve(Number(a)); break;
      case "unpause": r = await v.unpause(); break;
      case "approve-payee": r = await v.setPayee(a, "approved"); break;
      case "unblock-payee": r = await v.setPayee(a, "unknown"); break;
      case "add-bill": // <payee> <amount> <memo> [days until due] [period days]
        r = await v.addBill(a, units(b), BigInt(Number(rest[4] ?? 0) * 86400), BigInt(Math.floor(Date.now() / 1000) + Number(d ?? 0) * 86400), c);
        break;
      case "withdraw": r = await v.withdraw(a, units(b)); break;
      case "allow-target": r = await v.setTarget(a, true); break;
      case "forbid-target": r = await v.setTarget(a, false); break;
      case "recall": r = await v.recall(a, units(b)); break;
      case "renew-agent": // <G…> <days>
        r = await v.setAgent(a, BigInt(Math.floor(Date.now() / 1000) + Number(b) * 86400));
        break;
      default:
        throw new Error("owner approve <proposal> | unpause | approve-payee <G…> | unblock-payee <G…> | add-bill <G…> <amount> <memo> [days] [period days] | withdraw <G…> <amount>");
    }
    console.log(`done: ${r.result ?? ""} ${explorer(r.hash)}`);
    break;
  }
  case "attack":
    await attack(await Vault.connect(vaultId(), need("AGENT_SECRET")));
    break;
  default:
    console.log("usage: tsx src/main.ts round [--all [--bills]] | invest --all | bot | status | read-invoice <file> | attack | owner <action>");
    process.exitCode = 1;
}
} catch (e) {
  console.error(`refused: ${refusal(e)}`, process.env.FISC_DEBUG ? e : "");
  process.exitCode = 1;
}

/**
 * Read the agent's own payments back from the chain. False if its history may have holes: then nothing is paid.
 * A replaced key's payments are under its old address: list those in FISC_PAST_AGENTS.
 */
async function syncOwn(me: string): Promise<boolean> {
  const state = loadState();
  const past = (process.env.FISC_PAST_AGENTS ?? "").split(",").map((a) => a.trim()).filter(Boolean);
  const ok = await readOwnPayments(state, [me, ...past]).catch((e) => {
    console.log(`own payments not read from Horizon: ${(e as Error).message.split("\n")[0]}${state.own?.read ? "; using the saved copy" : ""}`);
    return state.own?.read === true;
  });
  saveState(state);
  return ok;
}

/** The registered vaults that gave their agent role to `me` and run code this agent knows, the main vault first. */
async function served(me: string, main?: string): Promise<string[]> {
  const { serve, skipped } = await vaultsToServe(me, main, await registeredVaults(), async (id) => {
    const code = await codeHash(id);
    if (!KNOWN_VAULT_CODE.has(code)) return { agent: "", expires: 0n, code }; // never call unknown code, not even to read it
    const v = await Vault.connect(id);
    return { agent: await v.agent(), expires: await v.agentExpires(), code };
  });
  for (const s of skipped) console.log(`skip ${s.id}: ${s.why}`);
  return serve;
}

/**
 * A founder's vault lends spare cash to Blend when it holds Blend's test USDC and
 * the owners allowed the Blend adapter. Investing still needs a proof and the
 * owners' approval; Circle-USDC vaults keep their cash (Blend's pool takes no other token).
 */
/** The smallest investment worth a proof, in whole tokens (FISC_MIN_MOVE); 1,000 by default. */
function minMove(): bigint {
  const n = Number(process.env.FISC_MIN_MOVE ?? "1000");
  if (!Number.isInteger(n) || n <= 0) throw new Error("FISC_MIN_MOVE must be a whole number of tokens");
  return BigInt(n) * 10_000_000n;
}

async function savingsFor(vault: Vault): Promise<string | undefined> {
  const { readFileSync } = await import("node:fs");
  const d = JSON.parse(readFileSync(new URL("../../deployments/testnet.json", import.meta.url), "utf8"));
  if ((await vault.token().catch(() => "")) !== d.lending_token) return undefined;
  return (await vault.allowed(BLEND_ADAPTER)) ? BLEND_ADAPTER : undefined;
}

/**
 * Once a day, renew the storage lifetimes of every vault this agent serves, the
 * register, the alert link and the councils that own the vaults (src/keepalive.ts).
 */
async function dailyKeepAlive(secret: string, serve: string[], main?: string) {
  const { existsSync, readFileSync, writeFileSync } = await import("node:fs");
  const stamp = process.env.FISC_STATE ? `${process.env.FISC_STATE}.keepalive` : ".fisc-keepalive";
  const last = existsSync(stamp) ? Number(readFileSync(stamp, "utf8")) : 0;
  if (Date.now() - last < 23 * 3600_000 && !process.env.FISC_KEEPALIVE_NOW) return;
  const { keepAlive, vaultKeys, profileKeys, instanceKey, dataKey, enumKey, lookup } = await import("./keepalive.ts");
  const { rpc, Address } = await import("@stellar/stellar-sdk");
  const d = JSON.parse(readFileSync(new URL("../../deployments/testnet.json", import.meta.url), "utf8"));
  const keys = [];
  const owners: string[] = [];
  const ownerFailures: string[] = [];
  const all = [...new Set([...(main ? [main] : []), ...serve])];
  for (const id of all) {
    const v = await Vault.connect(id);
    const [bills, proposals, owner] = await Promise.all([v.bills(), v.proposals(), v.owner()]);
    keys.push(...vaultKeys(id, bills, proposals, id === main ? knownPayees().map((p) => p.address) : []));
    owners.push(owner);
    if (owner.startsWith("C")) keys.push(instanceKey(owner)); // a council
    // The price recorder and the proof verifier its risk policy names.
    const risk = await v.risk();
    if (risk) keys.push(instanceKey(risk.prices), instanceKey(risk.verifier));
    // Where its savings sit: the target contract and the vault's record there (the Blend adapter's Shares).
    for (const p of await v.positions()) keys.push(instanceKey(p.target), dataKey(p.target, enumKey("Shares", new Address(id).toScVal())));
    if (d.alert_link) keys.push(dataKey(d.alert_link, enumKey("Link", new Address(id).toScVal())));
  }
  const profile = profileId();
  if (profile) {
    // Every registered company's owner, not only the vaults this agent serves:
    // each owner's own vault list (Owned) expires too.
    const registered = await registeredVaults(profile);
    for (const id of registered.filter((r) => !all.includes(r))) {
      try {
        owners.push(await (await Vault.connect(id)).owner());
      } catch (e) {
        ownerFailures.push(`owner of ${id} unreadable, so its Owned list was not renewed (${String((e as Error)?.message ?? e).split("\n")[0].slice(0, 60)})`);
      }
    }
    keys.push(...profileKeys(profile, registered, owners));
  }
  if (d.alert_link) keys.push(instanceKey(d.alert_link));
  const riskDeploy = JSON.parse(readFileSync(new URL("../../deployments/testnet-risk.json", import.meta.url), "utf8"));
  if (riskDeploy.gate) keys.push(instanceKey(riskDeploy.gate));
  // The savings vault's current gate (deployments/testnet-risk-v2.json); served vaults add theirs too.
  const riskNow = JSON.parse(readFileSync(new URL("../../deployments/testnet-risk-v2.json", import.meta.url), "utf8"));
  if (riskNow.gate) keys.push(instanceKey(riskNow.gate));
  const r = await keepAlive(new rpc.Server(TESTNET.rpcUrl), Keypair.fromSecret(secret), TESTNET.networkPassphrase, keys);
  // Proof that it took: the shortest time to live left among the entries, after.
  const { rpc: R } = await import("@stellar/stellar-sdk");
  const server = new R.Server(TESTNET.rpcUrl);
  const latest = (await server.getLatestLedger()).sequence;
  let least = Infinity;
  for (let i = 0; i < keys.length; i += 10) for (const e of (await lookup(server, keys.slice(i, i + 10))).entries) least = Math.min(least, (e.liveUntilLedgerSeq ?? 0) - latest);
  console.log(`keep-alive: shortest time to live now ${least} ledgers (about ${Math.round((least * 5) / 86400)} days)`);
  console.log(`keep-alive: ${r.checked} storage entries checked, ${r.renewed} renewed, ${r.restored} restored, ${r.absent} never created${r.hashes.length ? ` (${r.hashes.map(explorer).join(", ")})` : ""}`);
  r.failed.push(...ownerFailures);
  // Not done while anything is left: the next round tries again instead of waiting a day.
  if (r.failed.length) {
    console.log(`keep-alive: ${r.failed.length} entries still need attention; will retry next round:\n  ${r.failed.join("\n  ")}`);
    return r.failed.length;
  }
  writeFileSync(stamp, String(Date.now()));
}
