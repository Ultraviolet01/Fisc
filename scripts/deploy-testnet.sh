#!/usr/bin/env bash
# Deploy a complete Coffer demo to Stellar testnet: a test dollar (CUSD), the
# vault, and a set of bills that exercise every rule. Needs the stellar CLI
# (v23+) and Rust with the wasm32v1-none target. Writes deployments/testnet.json.
set -euo pipefail
cd "$(dirname "$0")/.."
NET=testnet
S="stellar"

key() { # create and fund a testnet identity once
  $S keys address "$1" >/dev/null 2>&1 || $S keys generate "$1" --network $NET --fund >/dev/null
  $S keys address "$1"
}

OWNER=$(key coffer-owner)
AGENT=$(key coffer-agent)
GUARDIAN=$(key coffer-guardian)
ISSUER=$(key coffer-issuer)
NORTHWIND=$(key coffer-northwind)
ATLAS=$(key coffer-atlas)
HARBOR=$(key coffer-harbor)
FRAUD=$(key coffer-fraud)
echo "owner $OWNER  agent $AGENT  guardian $GUARDIAN"

# The test dollar: a classic asset with its Stellar Asset Contract.
ASSET="CUSD:$ISSUER"
TOKEN=$($S contract asset deploy --asset "$ASSET" --source coffer-issuer --network $NET 2>/dev/null || $S contract id asset --asset "$ASSET" --network $NET)
for v in coffer-northwind coffer-atlas coffer-harbor coffer-fraud coffer-owner; do
  $S tx new change-trust --source $v --line "$ASSET" --network $NET >/dev/null 2>&1 || true
done
echo "token $TOKEN"

$S contract build --package coffer-vault >/dev/null
WASM=target/wasm32v1-none/release/coffer_vault.wasm
D=10000000 # 7 decimals
VAULT=$($S contract deploy --wasm $WASM --source coffer-owner --network $NET -- \
  --owner "$OWNER" --agent "$AGENT" --guardian "$GUARDIAN" --token "$TOKEN" \
  --policy "{\"per_payment_cap\":\"$((2000*D))\",\"daily_cap\":\"$((3000*D))\",\"cash_buffer\":\"$((5000*D))\"}")
echo "vault $VAULT"

inv() { $S contract invoke --id "$VAULT" --source coffer-owner --network $NET -- "$@"; }
$S contract invoke --id "$TOKEN" --source coffer-issuer --network $NET -- mint --to "$VAULT" --amount $((20000*D)) >/dev/null

NOW=$(date +%s)
MONTH=$((30*24*3600))
inv set_payee --payee "$NORTHWIND" --status Approved >/dev/null
inv set_payee --payee "$ATLAS" --status Approved >/dev/null
# 1. Routine: the agent pays it alone.
inv add_bill --payee "$NORTHWIND" --amount $((1240*D)) --period $MONTH --first_due $NOW --memo '"Northwind Hosting monthly"'
# 2. Routine but large: over the 2,000 per-payment cap, goes to the owner.
inv add_bill --payee "$ATLAS" --amount $((2600*D)) --period $MONTH --first_due $NOW --memo '"Atlas Cloud annual support"'
# 3. A payee the owner never approved: the vault refuses the agent, it proposes.
inv add_bill --payee "$HARBOR" --amount $((900*D)) --period 0 --first_due $NOW --memo '"Harbor Office Lease January"'
# 4. Phishing that slipped into the bill list: lookalike name, attacker's account, approved by mistake.
inv set_payee --payee "$FRAUD" --status Approved >/dev/null
inv add_bill --payee "$FRAUD" --amount $((1240*D)) --period 0 --first_due $NOW --memo '"Northw1nd Hosting - new bank details"'
# 5. Not due for a month: nothing happens.
inv add_bill --payee "$NORTHWIND" --amount $((300*D)) --period 0 --first_due $((NOW+MONTH)) --memo '"Northwind domain renewal"'

mkdir -p deployments
cat > deployments/testnet.json <<JSON
{
  "network": "testnet",
  "vault": "$VAULT",
  "token": "$TOKEN",
  "asset": "$ASSET",
  "owner": "$OWNER",
  "agent": "$AGENT",
  "guardian": "$GUARDIAN",
  "payees": { "northwind": "$NORTHWIND", "atlas": "$ATLAS", "harbor": "$HARBOR", "fraud": "$FRAUD" }
}
JSON
cat > agent/payees.json <<JSON
[
  { "name": "Northwind Hosting", "address": "$NORTHWIND" },
  { "name": "Atlas Cloud", "address": "$ATLAS" }
]
JSON
echo "wrote deployments/testnet.json and agent/payees.json"
