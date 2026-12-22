// Used by .github/workflows/prove-demo.yml: record fresh prices on the live
// recorder with a throwaway account, then prove the value at risk of <amount>
// over the recorded window. Writes the proof, with the window it rests on.
import { writeFileSync, readFileSync } from "node:fs";
import { Keypair } from "@stellar/stellar-sdk";
import { prove, readWindow, recordPrices, valueAtRisk } from "./risk.ts";

const [amountArg, out] = process.argv.slice(2);
const amount = BigInt(amountArg);
const risk = JSON.parse(readFileSync(new URL("../../deployments/testnet-risk-v2.json", import.meta.url), "utf8")); // the savings vault's current gate
const GATE: string = risk.gate;
const LIMIT_BPS = 50, LAG = 12;
const kp = Keypair.random();
await fetch(`https://friendbot.stellar.org/?addr=${kp.publicKey()}`);
try {
  console.log(`recorded: ${await recordPrices(GATE, kp)}`);
} catch (e) {
  console.log(`nothing new to record (${(e as Error).message.split("\n")[0].slice(0, 80)})`);
}
const w = await readWindow(GATE);
console.log(`window ${w.length} prices, newest ${new Date(Number(w.at(-1)!.ts) * 1000).toISOString()}; core value at risk ${valueAtRisk(w, amount, LAG)}`);
const proof = prove(w, amount, LIMIT_BPS, LAG);
writeFileSync(out, JSON.stringify({ ...proof, amount: amount.toString(), newest: Number(w.at(-1)!.ts) }));
console.log(`proved: var ${proof.var}`);
