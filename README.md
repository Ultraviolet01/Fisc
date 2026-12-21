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

### Idle cash, key expiry, multisig

- **Idle cash earns.** `invest(target, amount)` lets the agent move cash into a savings contract, but only one the owner allowed (`set_target`), and only up to `spare()`: balance minus the cash buffer minus every bill due within 14 days. Money for upcoming bills never leaves. `recall` brings cash back and checks the vault's balance rose by exactly that amount. The agent recalls on its own when bills come due ([`agent/src/treasury.ts`](agent/src/treasury.ts)). The savings contract on testnet ([`contracts/savings`](contracts/savings/src/lib.rs)) pays a fixed rate from a reserve; it stands in for a real Stellar lending pool, which plugs in through the same three-function interface (`deposit`, `withdraw`, `balance`).
- **The agent's key expires.** It works until `agent_expires` (90 days at deploy); after that it can do nothing until the owner renews it with `set_agent`. A forgotten or leaked key stops on its own.
- **The owner is a 2-of-3 multisig.** The owner is a normal Stellar account with three signers and a medium threshold of 2, so every owner action in the vault needs two keys. This is Stellar's own account multisig: the vault's `owner.require_auth()` checks it with no contract code. [`agent/src/multisig.ts`](agent/src/multisig.ts) signs one authorization with several keys.
- **Claude checks payments before they go out.** Before the agent pays a bill alone, Claude reviews it against the payee's history ([`agent/src/review.ts`](agent/src/review.ts)). It can only hold a payment for the owner, never approve one, and any error holds the payment.

### What the vault cannot protect against

If the **owner** approves a fraudster's account and lists their bill, the agent key can pay it inside the limits; the off-chain lookalike check would still hold it, but a stolen agent key skips off-chain checks. Keep payee approval for accounts you have verified. Caps and the 24-hour budget bound the damage either way.

## Live on Stellar testnet

| | |
|---|---|
| Fisc vault | [`CCAQFRPK5E5GGJV5RPKJA7OYEWCMWRFEWIPKLHP7OINDQIX5JB5C5ABZ`](https://stellar.expert/explorer/testnet/contract/CCAQFRPK5E5GGJV5RPKJA7OYEWCMWRFEWIPKLHP7OINDQIX5JB5C5ABZ) |
| Wasm hash | `61c80caa2d9914967645e8a2746bb11c96634f4b539bfdd45a630246ed5b35b5` |
| Savings (where idle cash goes) | [`CBYCUMMOGBNIM4WYEVHUN6KRB432QWPTD6AHQO7OFNYVITD3B4HAGH77`](https://stellar.expert/explorer/testnet/contract/CBYCUMMOGBNIM4WYEVHUN6KRB432QWPTD6AHQO7OFNYVITD3B4HAGH77), 8% a year from a 2,000 CUSD reserve |
| CUSD test dollar (Stellar Asset Contract) | `CAMASJTMJCPSLXIQQLI3Q275RSRB5CVKZPUDWIXI4VOTCLAJPST4UR2Y` |
| Owner | `GDRUF3…GNRO`, a **2-of-3 Stellar multisig account** (owner, co-founder, accountant) |
| Agent / guardian | `GCMXTL…HCQ2` (key valid 90 days) / `GBUEV5…UCZL` |
| Limits | 2,000 per payment, 3,000 per 24 hours, 5,000 cash buffer; funded with 20,000 CUSD |

Full addresses and every deploy transaction: [deployments/testnet.json](deployments/testnet.json).

### The demo, run on testnet

Five bills were listed: a routine hosting bill, a large bill over the cap, a bill from a payee never approved, a phishing lookalike ("Northw1nd Hosting new bank details", paying an attacker's account), and a bill not due for a month.

**1. The agent's round** (`npm run round`):

| Bill | Agent did | Why | Transaction |
|---|---|---|---|
| #1 Northwind Hosting, 1,240 | **paid alone** | inside every rule | [`554a215f…`](https://stellar.expert/explorer/testnet/tx/554a215f42f86d3e1098169cc0035800a47d5097916fc3d75225b595786f4866) |
| #2 Atlas Cloud, 2,600 | proposed to the owner | over the per-payment cap | [`cf96a617…`](https://stellar.expert/explorer/testnet/tx/cf96a61711a8e4e3ad28d206da13e3a78d366905947cca95c5f8b43656cee005) |
| #3 Harbor Office Lease, 900 | proposed | payee not approved | [`0181b075…`](https://stellar.expert/explorer/testnet/tx/0181b0754987d9a1eae176687eb47302674596374537391ed6a9b262aca05fde) |
| #4 "Northw1nd Hosting new bank details", 1,240 | proposed | lookalike of Northwind at another account | [`51b9359f…`](https://stellar.expert/explorer/testnet/tx/51b9359fdc250a30de9cae8211e980670fb39bfe95a5ad208c2cc3fd190b0eab) |
| #5 Northwind domain renewal | nothing | not due | |
| idle cash | **moved 9,020 to savings** | 18,760 balance − 5,000 buffer − 4,740 bills due within 14 days | [`e17f2ed4…`](https://stellar.expert/explorer/testnet/tx/e17f2ed40cd7263febaae3d75f0d29aefe0cef37e4f6e77d578536f2d6fef307) |

**2. A stolen agent key** (`npm run attack`) tried thirteen things against the live vault, all refused in simulation, so nothing was signed or sent: invented bill numbers (`NoSuchBill`), paying a bill again (`NotDue`), the over-cap bill (`OverPaymentCap`), the unapproved and phishing payees (`NewPayee`), **investing into an address the attacker controls (`TargetNotAllowed`)**, **investing more than the spare cash (`OverSpareCash`)**, and pausing, blocking or rejecting (`NotOwnerOrGuardian`). Balance before and after: identical.

**3. The guardian** (the Telegram bot's key, run with `npm run guardian`): rejected the phishing proposal [`7618c937…`](https://stellar.expert/explorer/testnet/tx/7618c93708ea6cec8c1e7cc9634ec38513097f06073f8fe78e741be905fcd26c) and blocked the attacker's account [`f935c463…`](https://stellar.expert/explorer/testnet/tx/f935c4639b829d97b372e151bb2e8c15491498dc967e3079100463967497bdce).

**4. The owner, signing 2-of-3** (`npm run owner` with two keys in `OWNER_COSIGNERS`):
- Approved the Harbor proposal with the owner and co-founder keys; the vault paid it: [`429c2860…`](https://stellar.expert/explorer/testnet/tx/429c2860c3763b9b6e25e67aab2cdc558ef489479ec340e3ec3f822328979581)
- The same approval signed by **one** key, the owner's or the co-founder's: refused by Stellar's own account check (`Error(Auth, InvalidAction)`). Nothing in the contract had to change for this.
- Recalled 1,000 from savings to the vault: [`b4615d89…`](https://stellar.expert/explorer/testnet/tx/b4615d895358b9d3cea73818aa5f2b15095026bc7004a75a0e413c666dc20fe3)
- Set the agent's key to expire now [`6380a624…`](https://stellar.expert/explorer/testnet/tx/6380a6246d74f459cb256b638d65f75e56f353404377500710fa146aba5e1815); the agent's next eleven attempts all came back `AgentExpired`. Renewed it for 90 days: [`29d2a41a…`](https://stellar.expert/explorer/testnet/tx/29d2a41a655cbfb71a819af35d1b10ba7c8402e4a347b505e306a218278f7b39)

### A council of owners, voting on chain

Plain Stellar multisig only checks that a transaction carries enough signatures; co-signers trade signatures privately and nothing records who proposed, who agreed, or who refused. The **council** contract ([`contracts/council`](contracts/council/src/lib.rs)) makes that a record. It is the vault's owner. A member proposes an action, the others **approve** or **object** on chain, and once enough approve, anyone may **execute** it before it expires (at most 30 days).

- Actions: a call to the vault (approve a bill, withdraw, allow a savings target, **hand the company to a new owner**) or a change to the council (add or remove a member, change the number of approvals). The council changes itself only by its own vote.
- Up to 20 members, any threshold from 1 to the number of members. A removed member's earlier votes stop counting.
- When enough members object that approval can no longer be reached, the proposal closes as rejected.
- Handing over the company needs the buyer's signature as well: `set_owner` asks the new owner to accept.

Live on testnet: council [`CBQJ453M…`](https://stellar.expert/explorer/testnet/contract/CBQJ453MSJBGUD2LFN5ONRLODWM4NTPI63IH5OTV52OD5UVXQUHLRZ23) (3 members, 2 approvals) owning vault [`CCZKATFZ…`](https://stellar.expert/explorer/testnet/contract/CCZKATFZZWTWUUOSCLWGCVDGDZ4CKGACCID2PZGG7PY7G422FSM27QYB) with 5,000 CUSD (`npm run deploy-council`, [deployments/testnet-council.json](deployments/testnet-council.json)):

| Step | Outcome | Transaction |
|---|---|---|
| CEO proposes withdrawing 250 for the auditor | proposal #1 | [`1cec0c19…`](https://stellar.expert/explorer/testnet/tx/1cec0c193a5f461d39fb4a3758446b15d4ae83d925e000d50249628198499967) |
| execute with 1 of 3 approvals | refused: NotEnoughApprovals |  |
| an outsider proposes | refused: NotMember |  |
| co-founder approves | 2 of 3 | [`4a56a4ba…`](https://stellar.expert/explorer/testnet/tx/4a56a4ba2941f2714a26a96489e0c62c5b4d687743ccc866653444aeaede0c8f) |
| execute | paid 250 to the accountant | [`37e0998c…`](https://stellar.expert/explorer/testnet/tx/37e0998cb7b88a01a035a65ff604e942b9ff90958067f8def137967c409410bb) |
| CEO proposes sending 4,000 to the CEO | proposal #2 | [`101a8c65…`](https://stellar.expert/explorer/testnet/tx/101a8c65bcd082c845260b5e8668363f42327dd17c1f8881dd085bd2385c5059) |
| co-founder objects |  | [`5fe2c685…`](https://stellar.expert/explorer/testnet/tx/5fe2c685e9912fac78ded4cea0452d851b2e37f8971bbbde6aee944220f34825) |
| accountant objects | now rejected: 2 can no longer approve | [`5eccdddf…`](https://stellar.expert/explorer/testnet/tx/5eccdddfee64f7630d7d3e862c2a188c1ffc850908fdb5a881d5b0035b88760b) |
| CEO executes anyway | refused: NotOpen |  |
| CEO proposes handing the vault to the buyer | proposal #3 | [`990d5f0e…`](https://stellar.expert/explorer/testnet/tx/990d5f0e2b9ed2b9d9bf715ca236094d69f47cd9c8797f510d6031a74e2b06f4) |
| accountant approves | 2 of 3 | [`cdd1b97f…`](https://stellar.expert/explorer/testnet/tx/cdd1b97fb854eab95b3aa8dcdeff27e3608a8620df59ae581b9f9c60d7abb798) |
| buyer executes and accepts | the buyer now owns the vault | [`5bac57c2…`](https://stellar.expert/explorer/testnet/tx/5bac57c2d202bc03566c14ed3aa669739f3499dd0ecb70c3de48e5822d5857ba) |

Afterwards the vault's `owner()` reads the buyer's address, and its balance is 4,750.

### With real Circle testnet USDC

A second vault holds **Circle's testnet USDC** (issuer `GBBD47…LLFLA5`) instead of CUSD: [`CDWWEHQK…RZJYJPET`](https://stellar.expert/explorer/testnet/contract/CDWWEHQKODPXPVUELPZRS5SE3UNN3DSDHG7QUOXFRJYZ5LK7RZJYJPET), funded with 15 USDC from Circle's faucet, limits 5 per payment, 8 per day, 4 buffer ([deployments/testnet-usdc.json](deployments/testnet-usdc.json), deployed by `npm run deploy-usdc`). Same contract, same agent:

| Bill | Agent did | Transaction |
|---|---|---|
| Northwind Hosting, 3 USDC | **paid alone**; Northwind's account received 3.0000000 USDC | [`d42e26d8…`](https://stellar.expert/explorer/testnet/tx/d42e26d8ea650b14abbb0927619c3dc5c679d23c2327e2481a72f753218c391e) |
| Atlas Cloud, 6 USDC | proposed: over the per-payment cap | [`d67484d7…`](https://stellar.expert/explorer/testnet/tx/d67484d771745503b5abc195893bedc333a91763cd727add36bd2bba1ae3f96a) |
| "Northw1nd Hosting new bank details", 3 USDC | proposed: lookalike | [`58e16843…`](https://stellar.expert/explorer/testnet/tx/58e1684336385ba6371fdf183da00fa8a885b5eb273d7a331952fc4698074749) |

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
cargo test                       # 33 contract tests: vault 25, council 8
cd agent && npm ci && npm test   # 30 agent tests: guards, Claude review, treasury, multisig, cross-chain, bot
cd web && npm ci && npm test     # 4 dashboard tests: amounts, labels, roles
```

**Watch the deployed vault** (read-only, no keys):

```bash
cd agent && npm ci
FISC_VAULT=CCAQFRPK5E5GGJV5RPKJA7OYEWCMWRFEWIPKLHP7OINDQIX5JB5C5ABZ npm run status
```

**Deploy your own copy and run the whole demo:**

```bash
stellar contract build              # at the repository root
cd agent && npm ci
npm run deploy                      # funds keys, deploys CUSD, the vault and savings, lists 5 bills, makes the owner 2-of-3
```

`npm run deploy` saves the generated keys to `agent/.fisc-keys.json` (git-ignored) unless `stellar keys` identities named `fisc-owner`, `fisc-agent`, ... already exist. Copy `agent/.env.example` to `agent/.env` and fill in `FISC_VAULT` (from `deployments/testnet.json`) and the secrets, then:

```bash
npm run round                       # the agent: pays what fits, proposes the rest
npm run attack                      # a stolen agent key against your vault
npm run guardian -- /reject 3       # also /pause, /block G…, /status
OWNER_COSIGNERS=S…,S… npm run owner -- approve 1   # two of the owner's keys; FEE_PAYER_SECRET pays the fee
                                    # also unpause, approve-payee, add-bill, withdraw, allow-target, recall, renew-agent
npm run read-invoice -- invoice.pdf # needs ANTHROPIC_API_KEY (or `ant auth login`)
npm run bot                         # the Telegram guardian; needs TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID
```

Environment variables (names only, see [agent/.env.example](agent/.env.example)): `FISC_VAULT`, `AGENT_SECRET`, `GUARDIAN_SECRET`, `OWNER_SECRET`, `OWNER_COSIGNERS`, `FEE_PAYER_SECRET`, `FISC_SAVINGS`, `FISC_REVIEW`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `ANTHROPIC_API_KEY`, optional `STELLAR_RPC_URL`.

## Status (honest)

| Part | State |
|---|---|
| Vault contract | Done. 25 tests, including every owner function refused to the agent and guardian keys with real signature checks, key expiry, and investing only spare cash into allowed targets. Deployed on testnet. |
| Agent round, off-chain guards, treasury | Done. Run live on testnet (above). |
| Multisig owner | Done. 2-of-3 on testnet; two keys accepted, one refused (above). |
| Council (on-chain approvals) | Done. 8 tests; run on testnet: approve, object, reject, withdraw, hand the company to a buyer (above). |
| Attack suite | Done. Run live; the refusals are the vault's answers in simulation, so no failed transactions were submitted. |
| Savings contract | A fixed-rate testnet stand-in, not a real lending pool. Interest is paid from a reserve the operator funds. |
| Claude payment review | Built and tested with a fake reviewer (5 tests), but **not yet run against the live model**; the round above ran with it off. |
| Invoice reader (Claude) | Built and its review logic tested (5 tests), but **not yet run against the live model**. |
| Telegram bot | Built and its command parser tested, but **not run against Telegram yet**. |
| Owner dashboard | Read-only view tested in a browser against the live vault: balance, savings, bills due, agent key days left. With the owner now 2-of-3, one wallet signature cannot approve; owner actions go through `npm run owner`. |
| Cross-chain deposits | In progress: Circle CCTP from Ethereum Sepolia into the USDC vault ([`agent/src/cctp.ts`](agent/src/cctp.ts), 3 tests). A 2 USDC burn is on Sepolia; the mint on Stellar has not landed yet. |
| Real USDC | Circle testnet USDC: done, a second vault paid a bill in it (above). Mainnet: not done. |

## Layout

```
contracts/vault/   the Soroban vault (Rust) and its tests
contracts/savings/ the testnet savings account idle cash goes into
contracts/council/ the owners' on-chain approval contract
web/               the owner's dashboard
agent/src/         round.ts (agent), guard.ts (off-chain checks), review.ts + invoice.ts (Claude),
                   treasury.ts (idle cash), multisig.ts (2-of-3 owner signing),
                   bot.ts + telegram.ts (guardian), attack.ts, deploy.ts, vault.ts (client)
deployments/       testnet addresses and transaction hashes
```
