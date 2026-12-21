// The account that funds the demo: made on first run (saved to agent/.env, git-ignored),
// funded with XLM by Friendbot, and given a trustline so it can hold Circle's testnet USDC.
// Then send it Circle USDC from https://faucet.circle.com (network: Stellar testnet).
// Usage: npm run fee-payer

import { Asset, Horizon, Keypair, Networks, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const CIRCLE_USDC = new Asset("USDC", "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5");
const horizon = new Horizon.Server("https://horizon-testnet.stellar.org");

let payer: Keypair;
if (process.env.FEE_PAYER_SECRET) payer = Keypair.fromSecret(process.env.FEE_PAYER_SECRET);
else {
  payer = Keypair.random();
  appendFileSync(fileURLToPath(new URL("../.env", import.meta.url)), `\nFEE_PAYER_SECRET=${payer.secret()}\n`);
  console.log("New fee payer, saved to agent/.env");
}
const account = await horizon.loadAccount(payer.publicKey()).catch(async () => {
  await fetch(`https://friendbot.stellar.org/?addr=${payer.publicKey()}`);
  return horizon.loadAccount(payer.publicKey());
});
if (!account.balances.some((b: any) => b.asset_code === "USDC" && b.asset_issuer === CIRCLE_USDC.issuer)) {
  const t = new TransactionBuilder(account, { fee: "1000", networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.changeTrust({ asset: CIRCLE_USDC })).setTimeout(60).build();
  t.sign(payer);
  await horizon.submitTransaction(t);
  console.log("Added a trustline for Circle's testnet USDC");
}
const bal = (await horizon.loadAccount(payer.publicKey())).balances.find((b: any) => b.asset_code === "USDC" && b.asset_issuer === CIRCLE_USDC.issuer) as any;
console.log(`Fee payer ${payer.publicKey()}`);
console.log(`Holds ${bal?.balance ?? "0"} Circle testnet USDC. The demo needs 20: get it at https://faucet.circle.com (USDC, Stellar testnet, this address).`);
