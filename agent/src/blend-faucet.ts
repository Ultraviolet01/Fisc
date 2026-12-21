// Collect Blend's testnet USDC for the fee payer. Blend's faucet gives each new
// account 1,000 test USDC (it returns a transaction its issuer has signed; the
// new account co-signs). Each account then sends its USDC on to the payer.
// Usage: npm run blend-faucet -- <thousands>

import { Asset, Horizon, Keypair, Networks, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const FAUCET = "https://ewqw4hx7oa.execute-api.us-east-1.amazonaws.com/getAssets?userId=";
const USDC = new Asset("USDC", "GATALTGTWIOT6BUDBCZM3Q4OQ4BO2COLOAZ7IYSKPLC2PMSOPPGF5V56");
const horizon = new Horizon.Server("https://horizon-testnet.stellar.org");
const n = Number(process.argv[2] ?? 1);

// A fresh checkout has no fee payer: make one and keep it in agent/.env (git-ignored).
let payer: Keypair;
if (process.env.FEE_PAYER_SECRET) payer = Keypair.fromSecret(process.env.FEE_PAYER_SECRET);
else {
  payer = Keypair.random();
  appendFileSync(fileURLToPath(new URL("../.env", import.meta.url)), `\nFEE_PAYER_SECRET=${payer.secret()}\n`);
  console.log(`New fee payer ${payer.publicKey()}, saved to agent/.env`);
}
// Funded by Friendbot, and able to hold Blend's USDC.
const payerAccount = await horizon.loadAccount(payer.publicKey()).catch(async () => {
  await fetch(`https://friendbot.stellar.org/?addr=${payer.publicKey()}`);
  return horizon.loadAccount(payer.publicKey());
});
if (!payerAccount.balances.some((b: any) => b.asset_code === "USDC" && b.asset_issuer === USDC.issuer)) {
  const t = new TransactionBuilder(payerAccount, { fee: "1000", networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.changeTrust({ asset: USDC })).setTimeout(60).build();
  t.sign(payer);
  await horizon.submitTransaction(t);
}

for (let i = 0; i < n; i++) {
  const kp = Keypair.random();
  await fetch(`https://friendbot.stellar.org/?addr=${kp.publicKey()}`);
  const tx = TransactionBuilder.fromXDR(await (await fetch(FAUCET + kp.publicKey())).text(), Networks.TESTNET);
  tx.sign(kp);
  await horizon.submitTransaction(tx);
  const acct = await horizon.loadAccount(kp.publicKey());
  const send = new TransactionBuilder(acct, { fee: "1000", networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.payment({ destination: payer.publicKey(), asset: USDC, amount: "1000" }))
    .setTimeout(60).build();
  send.sign(kp);
  const r = await horizon.submitTransaction(send);
  console.log(`${i + 1}/${n}: 1,000 USDC to the payer (${r.hash})`);
}
const bal = (await horizon.loadAccount(payer.publicKey())).balances.find((b: any) => b.asset_code === "USDC" && b.asset_issuer === USDC.issuer);
console.log(`payer holds ${bal?.balance} Blend test USDC`);
