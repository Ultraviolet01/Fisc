# Fisc

**An AI agent that pays a company's bills on Stellar, but can only pay the bills the owner listed: that payee, that amount, when due.**

Small and mid-size companies have no treasury team. Bills are paid by hand, and fake "we changed our bank details" invoices are one of the most expensive frauds businesses face. An AI agent could do the paying, but handing it a wallet key lets it pay anyone, including the next phishing invoice, or an attacker who steals the key.

Fisc keeps the company's money in its own Soroban vault. The agent's key can do exactly two things: **pay a listed bill by its number**, or **hand a bill to the owner**. It never chooses a payee or an amount; the vault reads both from the owner's listing. A Telegram guardian lets the owner stop everything from their phone, and that key can only make the rules stricter.

**Who it's for:** founders and small finance teams who hold stablecoins and want bills paid on time without giving an AI (or whoever steals its key) the power to pay anyone.

Built for Stellar Hacks: Full Orbit (December 14 to 29, 2026). All code in this repository was written during the hackathon.

## What the vault enforces

| Who | Can | Cannot |
|---|---|---|
| **Agent key** | `pay(bill_id)` a listed bill when: it is due (up to 3 days early), the payee is **approved** and not blocked, the amount is inside the **per-payment cap** and the **rolling 24-hour budget**, and the balance stays above the **cash buffer**. `propose(bill_id, reason)` to hand a due bill to the owner, one open proposal per bill per due date. | Name a payee or an amount, pay an unlisted bill, pay the same bill twice in a period, pay a new or blocked payee, change any rule, approve, withdraw, pause, block, reject. |
| **Guardian key** (Telegram bot) | `pause`, `block_payee`, `reject` a proposal. | Unpause, approve, unblock, withdraw, add bills, change limits. |
| **Owner** | Everything: list bills, approve payees, set limits, approve proposals (overriding caps and the buffer), unpause, withdraw. | Pay a **blocked** payee, approve a proposal for a bill edited since, pay while paused. |

On top of the vault, the agent runs off-chain checks before paying anything alone. They can only turn a payment into a proposal, never the reverse ([`agent/src/guard.ts`](agent/src/guard.ts)):

- **Lookalike payee:** a bill whose name folds to a known payee's ("Northw1nd Hosting new bank details" vs "Northwind Hosting") but pays a different account.
- **Address poisoning:** an account sharing the first five and last four characters with one the company pays.
- **Pressure text:** "new bank details", "urgent", "ignore previous instructions".
- **Amount spike:** more than 25% above the payee's last three payments.

**Invoices** (PDF, photo or text) are read by Claude into a draft bill ([`agent/src/invoice.ts`](agent/src/invoice.ts)). The invoice is treated as untrusted data; a draft is **held** when the name matches a known payee at another account, the details "changed", or the invoice tries to instruct the reader. The model never signs anything.

### What the vault cannot protect against

If the **owner** approves a fraudster's account and lists their bill, the agent key can pay it inside the limits; the off-chain lookalike check would still hold it, but a stolen agent key skips off-chain checks. Keep payee approval for accounts you have verified. Caps and the 24-hour budget bound the damage either way.

## Live on Stellar testnet

| | |
|---|---|
| Fisc vault | [`CCC2JCP46T3XXUAKHHGSM2WBMORVASYQYVV7ZQ24XSFU4GXZWCD7EZX7`](https://stellar.expert/explorer/testnet/contract/CCC2JCP46T3XXUAKHHGSM2WBMORVASYQYVV7ZQ24XSFU4GXZWCD7EZX7) |
| Wasm hash | `52da601c895ffe596ed24ef83f38b34d03470bdfa988893a8b17cd4a2e9cb3fb` |
| CUSD test dollar (Stellar Asset Contract) | `CAMASJTMJCPSLXIQQLI3Q275RSRB5CVKZPUDWIXI4VOTCLAJPST4UR2Y` |
| Owner / agent / guardian | `GDRUF3…GNRO` / `GCMXTL…HCQ2` / `GBUEV5…UCZL` (full addresses in [deployments/testnet.json](deployments/testnet.json)) |
| Limits | 2,000 per payment, 3,000 per 24 hours, 5,000 cash buffer; funded with 20,000 CUSD |

### The demo, run on testnet

Five bills were listed ([deploy transactions](deployments/testnet.json)): a routine hosting bill, a large bill over the cap, a bill from a payee never approved, a phishing lookalike ("Northw1nd Hosting new bank details", paying an attacker's account), and a bill not due for a month.

**1. The agent's round** (`npm run round`):

| Bill | Agent did | Why | Transaction |
|---|---|---|---|
| #1 Northwind Hosting, 1,240 | **paid alone** | inside every rule | [`dd5710a7…`](https://stellar.expert/explorer/testnet/tx/dd5710a71f22aa207215ec09e57da5932ad389b5e7973465a9ba471e37551ecb) |
| #2 Atlas Cloud, 2,600 | proposed to the owner | over the per-payment cap | [`405ba26b…`](https://stellar.expert/explorer/testnet/tx/405ba26b2b19d3adb9f461d52e9de9b54c4fad4317970709b9aea18f4c18e87d) |
| #3 Harbor Office Lease, 900 | proposed | payee not approved | [`d93c0a8a…`](https://stellar.expert/explorer/testnet/tx/d93c0a8aba1663910d2747b4aeda637dac2fc68dae477c1cbcb3e706ba2980f6) |
| #4 "Northw1nd Hosting new bank details", 1,240 | proposed | lookalike of Northwind at another account | [`437dcb24…`](https://stellar.expert/explorer/testnet/tx/437dcb24da5e1c1406b4fa74a4de6aa5cfcba8f87618b2abf03881dd4b9ad06b) |
| #5 Northwind domain renewal | nothing | not due | |

**2. A stolen agent key** (`npm run attack`) tried twelve things against the live vault. The vault refused every one in simulation, so nothing was signed or sent: invented bill numbers (`NoSuchBill`), paying a bill again (`NotDue`), the over-cap bill (`OverPaymentCap`), the unapproved and phishing payees (`NewPayee`), and pausing, blocking or rejecting (`NotOwnerOrGuardian`). Balance before and after: identical. After the guardian blocked the attacker's account, the same attempt returns `PayeeBlocked`.

**3. The guardian** (the Telegram bot's key, run from the terminal with `npm run guardian`):
- Rejected the phishing proposal: [`1afcdb8e…`](https://stellar.expert/explorer/testnet/tx/1afcdb8eeb8fc55422ccec03b27633459fde81ba79deaa6c1e1ec7caaf772cf5)
- Blocked the attacker's account: [`1300aa46…`](https://stellar.expert/explorer/testnet/tx/1300aa46374e8f0a4932264ce2d568bd6dd4cf3dab043a9ed92f32c6a5635a86)
- Paused the vault: [`910309e3…`](https://stellar.expert/explorer/testnet/tx/910309e315d07ced9f430764c7594d830783617c3d85e8800ce9104ee674fd22). The agent's next round paid nothing (`Paused`). `/unpause` was refused by the bot: it is the owner's alone.

**4. The owner** (`npm run owner`):
- Approved the over-cap Atlas bill, paid: [`f58baa58…`](https://stellar.expert/explorer/testnet/tx/f58baa58e769d851b2dee246f933454764ef6ac21435541a13c668dc52f4e611)
- Approved the new Harbor payee's bill, paid: [`664b1d02…`](https://stellar.expert/explorer/testnet/tx/664b1d0220dbd18e560d2f3ada49a85e1c8185541a109846df99e7f3b3c52edd)
- Tried to approve the rejected phishing proposal: refused (`ProposalClosed`).
- Unpaused: [`3f60a7a0…`](https://stellar.expert/explorer/testnet/tx/3f60a7a0ba42930560547627957b03e88338737b105a5053ff590b1aeafcaad9)

## The dashboard

`web/` is the owner's dashboard (React, Vite, the Stellar JavaScript SDK). It reads the vault straight from testnet with no wallet: balance, cash buffer, the agent's 24-hour spending, every bill with what the agent will do about it, and the proposals waiting for the owner, with fraud signals in red.

Connect **Freighter** (or, on testnet only, paste a key that stays in the tab's memory) and the dashboard shows what that key may do:
- **Owner:** approve and pay a proposal (a second confirmation when the agent flagged fraud), reject, block or approve payees, list a bill, change the limits, pause and unpause.
- **Guardian:** pause, block, reject. Nothing that loosens the rules.

Tested in a browser against the live vault: as the owner it approved a proposal (paid 900 CUSD, [`bbbd4383…`](https://stellar.expert/explorer/testnet/tx/bbbd43837c92cf6bae8ebdb432ee327936604abe8b4720421db06c17905222d7)) and blocked the "Atlas C1oud" lookalike's account ([`fb466198…`](https://stellar.expert/explorer/testnet/tx/fb4661989c4782ac2b9b42c18d57c5ccaca1d1536ab4d9bf18533039fe76a44f)). The Freighter path is built but was not exercised (the test browser has no wallet extension); the testnet-key path was.

```bash
cd web && npm ci && npm run dev     # open http://localhost:5173 (?vault=C… for another vault)
```

## How to run

Requirements: Rust with the `wasm32v1-none` target, the [stellar CLI](https://developers.stellar.org/docs/tools/cli) (v30, for `stellar contract build`), and Node.js 22.

**Tests** (no network, no keys):

```bash
cargo test                       # 18 contract tests
cd agent && npm ci && npm test   # 16 agent tests: guards, invoice review, bot commands
cd web && npm ci && npm test     # 4 dashboard tests: amounts, labels, roles
```

**Watch the deployed vault** (read-only, no keys):

```bash
cd agent && npm ci
FISC_VAULT=CCC2JCP46T3XXUAKHHGSM2WBMORVASYQYVV7ZQ24XSFU4GXZWCD7EZX7 npm run status
```

**Deploy your own copy and run the whole demo:**

```bash
stellar contract build              # at the repository root
cd agent && npm ci
npm run deploy                      # funds keys with Friendbot, deploys CUSD and the vault, lists 5 bills
```

`npm run deploy` saves the generated keys to `agent/.fisc-keys.json` (git-ignored) unless `stellar keys` identities named `fisc-owner`, `fisc-agent`, ... already exist. Copy `agent/.env.example` to `agent/.env` and fill in `FISC_VAULT` (from `deployments/testnet.json`) and the secrets, then:

```bash
npm run round                       # the agent: pays what fits, proposes the rest
npm run attack                      # a stolen agent key against your vault
npm run guardian -- /reject 3       # also /pause, /block G…, /status
npm run owner -- approve 1          # also unpause, approve-payee, add-bill, withdraw
npm run read-invoice -- invoice.pdf # needs ANTHROPIC_API_KEY (or `ant auth login`)
npm run bot                         # the Telegram guardian; needs TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID
```

Environment variables (names only, see [agent/.env.example](agent/.env.example)): `FISC_VAULT`, `AGENT_SECRET`, `GUARDIAN_SECRET`, `OWNER_SECRET`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `ANTHROPIC_API_KEY`, optional `STELLAR_RPC_URL`.

## Status (honest)

| Part | State |
|---|---|
| Vault contract | Done. 18 tests, including every owner function refused to the agent and guardian keys with real signature checks. Deployed on testnet. |
| Agent round, off-chain guards | Done. Run live on testnet (above). 8 tests. |
| Attack suite | Done. Run live; the refusals are the vault's answers in simulation, so no failed transactions were submitted. |
| Guardian and owner commands | Done. Run live from the terminal (above). |
| Telegram bot | Built and its command parser tested (3 tests), but **not run against Telegram yet**: no bot token in the development environment. |
| Invoice reader (Claude) | Built and its review logic tested (5 tests), but **not yet run against the live model**. |
| Owner dashboard | Done. Read-only view and owner actions tested in a browser against the live vault. Freighter signing built but not exercised. |
| Real USDC, mainnet | Not done. The demo uses CUSD, a test dollar issued for this deployment. |

## Layout

```
contracts/vault/   the Soroban vault (Rust) and its tests
web/               the owner's dashboard
agent/src/         round.ts (agent), guard.ts (off-chain checks), invoice.ts (Claude),
                   bot.ts + telegram.ts (guardian), attack.ts, deploy.ts, vault.ts (client)
deployments/       testnet addresses and transaction hashes
```
