// Put the main vault under the council. The council proposes and votes on
// "take the main vault"; when it executes, the council calls set_owner itself
// (that is how a contract agrees to become owner) and the current owner, the
// 2-of-3 multisig account, signs inside that call with two of its keys.

import { fileURLToPath } from "node:url";
import { Keypair, nativeToScVal } from "@stellar/stellar-sdk";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { Council } from "./council.ts";
import { multiAuthorizer } from "./multisig.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const main = JSON.parse(readFileSync(`${root}deployments/testnet.json`, "utf8"));
const cdep = JSON.parse(readFileSync(`${root}deployments/testnet-council.json`, "utf8"));
const key = (n: string) => Keypair.fromSecret(execFileSync("stellar", ["keys", "secret", `fisc-${n}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim());
const saved = JSON.parse(readFileSync(new URL("../.fisc-keys.json", import.meta.url), "utf8"));
const kp = (n: string) => { try { return key(n); } catch { return Keypair.fromSecret(saved[`fisc-${n}`]); } };
const [ceo, cofounder] = [kp("ceo"), kp("cofounder")];
const payer = Keypair.fromSecret(process.env.FEE_PAYER_SECRET!);
const cosigners = (process.env.OWNER_COSIGNERS_2OF3 ?? process.env.OWNER_COSIGNERS ?? "").split(",").filter(Boolean).map((s) => Keypair.fromSecret(s));

const c = new Council(cdep.council);
const action = { call: { target: main.vault, fn: "set_owner", args: [nativeToScVal(cdep.council, { type: "address" })] } };
const p = await c.propose(ceo, action, "Take ownership of the main Fisc vault");
console.log(`proposed #${p.result} ${p.hash}`);
const a = await c.approve(cofounder, p.result);
console.log(`co-founder approved ${a.hash}`);
const e = await c.execute(payer, p.result, false, { [main.owner]: multiAuthorizer(cosigners) as never });
console.log(`executed ${e.hash}`);

main.previous_owner = { address: main.owner, kind: "2-of-3 Stellar multisig account", signers: main.owner_signers };
main.owner = cdep.council;
main.owner_kind = "council contract";
main.council_members = cdep.members;
main.transactions.move_to_council = { propose: p.hash, approve: a.hash, execute: e.hash };
writeFileSync(`${root}deployments/testnet.json`, JSON.stringify(main, null, 2) + "\n");
console.log("updated deployments/testnet.json");
