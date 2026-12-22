// The owners' side of the main vault, now that the council owns it.
//
//   npm run council -- list
//   npm run council -- propose <member> approve-bill <vault proposal id>
//   npm run council -- propose <member> withdraw <G…> <amount>
//   npm run council -- propose <member> approve-payee <G…> | block-payee <G…> | unpause
//   npm run council -- propose <member> recall <target C…> <amount> | renew-agent <days> | set-owner <G… or C…>
//   npm run council -- propose <member> allow-target <C…> | set-agent <G…> [days] | set-guardian <G…> | set-name <company name> | set-risk [limit_bps] [lag]
//   npm run council -- approve <member> <id>     (also: object)
//   npm run council -- execute <id>
//
// <member> is ceo, cofounder or accountant: their keys come from the stellar
// CLI identities fisc-<member> or agent/.fisc-keys.json.

import { fileURLToPath } from "node:url";
import { Keypair, contract, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { Council, COUNCIL_ERRORS, type Action } from "./council.ts";
import { TESTNET } from "./vault.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const main = JSON.parse(readFileSync(`${root}deployments/testnet.json`, "utf8"));
const councilId: string = process.env.FISC_COUNCIL ?? main.owner;
const vaultId: string = process.env.FISC_VAULT ?? main.vault;
const D = 10_000_000n;

function member(name: string): Keypair {
  try {
    return Keypair.fromSecret(execFileSync("stellar", ["keys", "secret", `fisc-${name}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim());
  } catch {}
  const f = fileURLToPath(new URL("../.fisc-keys.json", import.meta.url));
  const s = existsSync(f) ? JSON.parse(readFileSync(f, "utf8"))[`fisc-${name}`] : undefined;
  if (!s) throw new Error(`no key for member "${name}"`);
  return Keypair.fromSecret(s);
}
const addr = (a: string) => nativeToScVal(a, { type: "address" });
const units = (s: string) => nativeToScVal(BigInt(Math.round(Number(s) * 1e7)), { type: "i128" });
const call = (fn: string, args: xdr.ScVal[]): Action => ({ call: { target: vaultId, fn, args } });

/** Turn "approve-bill 1" etc. into a vault call; the memo says what it does in words. */
export function vaultAction(kind: string, a: string[]): [Action, string] {
  switch (kind) {
    case "approve-bill": return [call("approve", [xdr.ScVal.scvU32(Number(a[0]))]), `Approve the vault's proposal #${a[0]}`];
    case "withdraw": return [call("withdraw", [addr(a[0]), units(a[1])]), `Withdraw ${a[1]} to ${a[0]}`];
    case "approve-payee": return [call("set_payee", [addr(a[0]), xdr.ScVal.scvU32(1)]), `Approve payee ${a[0]}`];
    case "block-payee": return [call("set_payee", [addr(a[0]), xdr.ScVal.scvU32(2)]), `Block payee ${a[0]}`];
    case "unpause": return [call("unpause", []), "Unpause the vault"];
    case "recall": return [call("recall", [addr(councilId), addr(a[0]), units(a[1])]), `Recall ${a[1]} from ${a[0]}`];
    case "renew-agent": {
      const until = BigInt(Math.floor(Date.now() / 1000) + Number(a[0]) * 86400);
      return [call("set_agent", [addr(main.agent), nativeToScVal(until, { type: "u64" })]), `Renew the agent's key for ${a[0]} days`];
    }
    case "allow-target": return [call("set_target", [addr(a[0]), xdr.ScVal.scvBool(true)]), `Allow the vault to invest in ${a[0]}`];
    case "set-agent": {
      const until = BigInt(Math.floor(Date.now() / 1000) + Number(a[1] ?? 90) * 86400);
      return [call("set_agent", [addr(a[0]), nativeToScVal(until, { type: "u64" })]), `Replace the agent's key with ${a[0]} for ${a[1] ?? 90} days`];
    }
    case "set-guardian": return [call("set_guardian", [addr(a[0])]), `Make ${a[0]} the vault's guardian`];
    case "link-telegram": {
      // a[0] is sha256(code) in hex; the code itself never leaves the caller.
      const link = (main as { alert_link: string }).alert_link;
      const action: Action = { call: { target: link, fn: "link", args: [addr(vaultId), xdr.ScVal.scvBytes(Buffer.from(a[0], "hex"))] } };
      return [action, "Link the owners' Telegram chat for alerts and the guardian"];
    }
    case "set-name": {
      // The company name, recorded on chain in contracts/profile; the bot and the dashboard read it.
      const profile = (main as { profile: string }).profile;
      const name = a.join(" ").trim();
      const action: Action = { call: { target: profile, fn: "set_name", args: [addr(vaultId), xdr.ScVal.scvString(name)] } };
      return [action, `Name the company "${name}"`];
    }
    case "set-risk": {
      // a = [limit_bps] [lag]: prices from the risk gate, RISC Zero's verifier, Fisc's VaR guest.
      // The current risk check (gate and guest image): deployments/testnet-risk-v2.json.
      const r = JSON.parse(readFileSync(`${root}deployments/testnet-risk-v2.json`, "utf8"));
      const limit = Number(a[0] ?? r.limit_bps), lag = Number(a[1] ?? r.lag);
      const risk = nativeToScVal(
        { prices: r.gate, verifier: r.verifier, image_id: Buffer.from(r.image_id, "hex"), limit_bps: limit, lag },
        { type: { prices: ["symbol", "address"], verifier: ["symbol", "address"], image_id: ["symbol", "bytes"], limit_bps: ["symbol", "u32"], lag: ["symbol", "u32"] } },
      );
      return [call("set_risk", [risk]), `Invest only with a RISC Zero proof that value at risk stays within ${limit / 100}% (lag ${lag})`];
    }
    case "approve-invest": return [call("approve_invest", [xdr.ScVal.scvU32(Number(a[0]))]), `Approve investment #${a[0]}: lend the proposed spare cash`];
    case "reject-invest": return [call("reject_invest", [addr(councilId), xdr.ScVal.scvU32(Number(a[0]))]), `Reject investment #${a[0]}`];
    case "set-owner": return [call("set_owner", [addr(a[0])]), `Hand the vault to ${a[0]}`];
    default: throw new Error(`unknown action ${kind}`);
  }
}

const refusal = (e: unknown) => {
  const m = String(e).match(/Error\(Contract, #(\d+)\)/);
  return m ? `refused: ${COUNCIL_ERRORS[Number(m[1])] ?? `vault error #${m[1]}`}` : `refused: ${String(e).split("\n")[0].slice(0, 160)}`;
};
const link = (h: string) => `https://stellar.expert/explorer/testnet/tx/${h}`;

if (import.meta.url === `file://${process.argv[1]}`) {
  const [cmd, ...rest] = process.argv.slice(2);
  const c = new Council(councilId);
  try {
    if (cmd === "list") {
      const r: any = await contract.Client.from({ contractId: councilId, rpcUrl: TESTNET.rpcUrl, networkPassphrase: TESTNET.networkPassphrase });
      const [next, threshold, members] = [(await r.next_id()).result, (await r.threshold()).result, (await r.members()).result];
      console.log(`council ${councilId}: ${members.length} members, ${threshold} approvals needed`);
      for (let id = 1; id < next; id++) {
        const p = (await r.proposal({ id })).result;
        const status = typeof p.status === "number" ? ["open", "executed", "rejected"][p.status] : String(p.status?.tag ?? p.status).toLowerCase();
        const late = status === "open" && Number(p.expires) * 1000 < Date.now() ? " (expired)" : "";
        console.log(`#${id} ${status}${late}  ${p.approvals.length} for, ${p.objections.length} against  "${p.memo}"`);
      }
    } else if (cmd === "propose") {
      const [who, kind, ...a] = rest;
      const [action, memo] = vaultAction(kind, a);
      const r = await c.propose(member(who), action, memo);
      console.log(`proposal #${r.result}: ${memo}\n${link(r.hash)}`);
    } else if (cmd === "approve" || cmd === "object") {
      const r = await c[cmd](member(rest[0]), Number(rest[1]));
      console.log(`${rest[0]} ${cmd === "approve" ? "approved" : "objected to"} #${rest[1]}\n${link(r.hash)}`);
    } else if (cmd === "execute") {
      const payer = process.env.FEE_PAYER_SECRET ? Keypair.fromSecret(process.env.FEE_PAYER_SECRET) : member("ceo");
      const r = await c.execute(payer, Number(rest[0]));
      console.log(`executed #${rest[0]}\n${link(r.hash)}`);
    } else {
      console.log("council list | propose <member> <action> ... | approve|object <member> <id> | execute <id>");
    }
  } catch (e) {
    console.log(refusal(e));
    process.exitCode = 1;
  }
}
