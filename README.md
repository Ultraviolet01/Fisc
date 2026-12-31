# Fisc

**An AI treasury agent for small companies on Stellar that cannot pay a stranger. If a fake "we changed our bank details" invoice fools the AI, or someone steals its key, the money still cannot go to an account the owners have not approved: a Soroban vault refuses the payment. Inside the rules the owners set (who can be paid, how much, and how much cash to keep), it pays the bills they listed, and puts spare cash to work on Blend only with a zero-knowledge risk proof and their approval. Everything else goes to the owners.**

![The owners' dashboard, showing the live demo company on Stellar testnet](docs/images/dashboard.png)

Small companies have no treasury team. Bills are paid by hand, which is what a fake "we changed our bank details" invoice counts on. That scam is a form of business email compromise, the second-costliest crime type in the FBI's [2025 internet crime report](https://www.ic3.gov/AnnualReport/Reports/2025_IC3Report.pdf): $3.05 billion reported lost, in 24,768 complaints. Handing an AI agent a wallet key would let it pay anyone, including the next phishing invoice. Fisc gives the agent a key that can only do what the vault allows:

- **The vault refuses:** a bill the owners did not list, an account they did not approve or have blocked, and anything over the caps or into the cash buffer.
- **The agent holds for the owners:** lookalike names and addresses, a second copy of an invoice, pressure wording, a first payment, and amounts more than 25% above usual.
- **What it cannot stop:** if the owners themselves approve a fraudster's account and list the bill, the agent can pay it.

> **Even with the agent's key stolen, a thief cannot send money to an account the owners never approved.** Tried on testnet: 13 attacks simulated with the agent's key against a live vault, all refused ([`npm run attack`](docs/DETAILS.md)). An independent audit comes before real money.

Built for Stellar Hacks: Full Orbit. **What existed before:** the dashboard's look and shell (theme, icons, stylesheet, landing page layout, sidebar, Excel export) is adapted from my earlier project [Keel](https://github.com/Ultraviolet01/Keel) ; **Written during the hackathon:** the Soroban contracts (vault, council, risk gate, Blend adapter, alert link, profile), the agent, the RISC Zero proof and its guest, Circle CCTP, the Telegram Worker, and the dashboard's Fisc pages and logic.

**Demo video (3 minutes):** [youtu.be/Tq98cljPk5o](https://youtu.be/Tq98cljPk5o)

**Live app (Stellar testnet):** [fisc-app.vercel.app](https://fisc-app.vercel.app/app)

## For judges: the two-minute version

| | Where to look |
|---|---|
| **It works, live** | `npm run tour` (one command, no keys, about a minute) checks the live vaults and every transaction behind each capability, then ends `TOUR PASSED`. Both loops ran on testnet by the scheduled agent: [savings](#the-demo-company-in-one-picture) (prove, propose, owner approves, cash into Blend) and bills (pay, hold, Telegram reject and block). |
| **Why a company would use it** | Small companies lose real money to "new bank details" invoices and have no treasury team. Fisc pays only bills the owners listed, flags lookalikes, poisoned addresses and pressure text, earns yield on spare cash, and a stolen agent key still cannot pay anyone else. |
| **Code quality** | 299 tests, including property tests against a second model of the vault's rules and Blend's real contracts failing in every way we could cause, plus fuzz and mutation tests (the mutation tests found and fixed a real decoder weakness). Every Fisc contract on testnet rebuilds byte for byte from this repository (`npm run verify-wasm`). An internal security review with every finding fixed or answered. CI runs everything and proves a real price window on every push. [Details](#security-status-not-audited). |
| **Stellar pieces used** | Soroban contracts (vault, 2-of-3 council, risk gate, Blend adapter, register), Reflector prices, Blend's lending pool, RISC Zero's Groth16 verifier on Soroban, Circle CCTP V2 with Ethereum, Arbitrum and Base Sepolia. |

## See it in one command

```bash
git clone https://github.com/Ultraviolet01/Fisc && cd Fisc && npm run tour
```

![npm run tour checking the live vaults and every transaction, ending TOUR PASSED](docs/images/tour.gif)

Node.js 22, no keys, no wallet, signs nothing; about a minute. It reads the demo company's two live vaults, confirms both are served by the same scheduled agent key and listed in the on-chain register, checks that the savings vault trusts exactly the recorded proof program (guest image) and price recorder, and that the recorder's price window is evenly spaced right now, and shows the savings vault's latest proof-backed investment. It then checks every transaction behind each capability in the table below on Horizon. For the cross-chain round trip it goes further: Circle's attestation service decodes each burn, the Sepolia receipts' CCTP V2 events must match it (amount, recipient, message nonce, and a message sent by Circle's Stellar contract), and the bills vault must be credited exactly the amount less Circle's fee. It ends `TOUR PASSED`. (The Arbitrum and Base CCTP runs are in [docs/DETAILS.md](docs/DETAILS.md); `npm run verify` checks those links too.)

`npm run verify` goes further: every test, the dashboard build, and every transaction linked from this README and [`docs/`](docs), 208 in all. It ends `VERIFY PASSED` with 0 failed and 0 skipped (12 steps on a fresh clone, counting the three installs). GitHub runs it on every push.

## The demo company, in one picture

One company, **Orbit Studio**, run by one scheduled agent, with two vaults: **bills** and **savings**.

> **Why two vaults and not one?** Normally it would be one. A single Fisc vault can already do both jobs: pay the bills, and lend only what is above the cash buffer and the next 14 days of bills. The split exists only because of testnet: Blend's testnet pool accepts only Blend's own test USDC, not Circle's, and a vault holds one token. So bills are paid from a vault holding Circle USDC, and lending runs from one holding Blend USDC. With a Blend pool that takes Circle's USDC, as on mainnet, one vault would do both.

The app hides the split: it shows both vaults as one company, with one total and the Circle and Blend amounts under it. Any founder can do the same: **Deposit** takes Circle USDC, Blend USDC or both, and the first Blend deposit opens the savings vault. Then turn lending on, and approve each proposal.

| Vault | Holds | What happens there |
|---|---|---|
| **Bills** [`CAFGKB…W3RZ`](https://stellar.expert/explorer/testnet/contract/CAFGKB3TQZDBS36V27JCBK6CPZDUXGW32IL3VQWQWA6KHQMPC6OPW3RZ) | Circle testnet USDC | The agent pays listed bills, defers what would break the cash buffer, and hands anything suspicious to the owners. The owners are a 2-of-3 on-chain council; the Telegram guardian can pause, block and reject. |
| **Savings** [`CBFK7Q…P5BQN`](https://stellar.expert/explorer/testnet/contract/CBFK7QNK7THF3NNY5C4IBV6ISIDTLYW5KVXFFW3ZJKHINTE3GQMP5BQN) | Blend test USDC | The agent proves with RISC Zero that moving spare cash keeps value at risk inside the owners' limit, and proposes it. The proof covers only an evenly spaced price window (one Reflector price every 5 minutes), which the price recorder also keeps on chain. Money moves into Blend only when the owner approves. |

```
every 15 minutes, the same agent key, on every vault in the on-chain register:
  bills:   pay due bills ─► off-chain checks + Claude review ─► unsure? propose to owners ─► Telegram
  savings: spare cash? ─► record Reflector prices ─► RISC Zero proof (Groth16) ─► propose_invest
                                                                                   │
                     owners approve within 2 hours of the newest price ◄───────────┘ ─► Blend pool
```

**The savings loop, run live by the scheduled agent on 21 Dec 2026:** a scheduled agent run on GitHub (started by hand) [recorded fresh Reflector prices](https://stellar.expert/explorer/testnet/tx/a6f2ba731503dee0fce8babb11cc31c6f1c390d69601e0f355274a3896911059), built the proof and [proposed investing 201 spare USDC](https://stellar.expert/explorer/testnet/tx/b6028b6485c059ffd7215f0b5239e05790d9fce8d27987df1c3317bc3aa0e183), with a proven value at risk of 0.055 (0.27%, limit 0.5%). The vault verified the proof on chain and moved nothing. The owner [approved](https://stellar.expert/explorer/testnet/tx/95e00a3cd6d9923fff67bf4aca8ed5fb0a3a1fcb8cd3ea873a017bf127c28024), and the 201 went into Blend's pool.

**Again on 22 Dec 2026, under the stricter risk check** (the guest that refuses uneven price windows, and the evenly spaced recorder): the scheduled agent run [recorded prices on the new recorder](https://stellar.expert/explorer/testnet/tx/1ed88262c5e2e3d3598b092449ec6403fd0766c316d3f17d96c52729290e936e). The keyless proving job made the proof with the new guest (image `1105add3…`), and the agent [proposed investing 100 spare USDC](https://stellar.expert/explorer/testnet/tx/41a772876e6bd5c753d2d8ae09276572e536163d69037e6d31b11127dfba203b), with a proven value at risk of 0.0147 (0.015%). The owner [approved](https://stellar.expert/explorer/testnet/tx/c76131053a51bc898201a6d6de7e5c7ad2aaf7897dc6ffcdc4ef3ed4bb9ded1a), and the 100 went into Blend (position 201.04 → 301.04).

**And for another company, on 24 Dec 2026:** Feliex, a company created in the app with its own owner wallet. The scheduled agent [proposed lending its 400 spare Blend USDC](https://stellar.expert/explorer/testnet/tx/a2e91cd5ea7098f311d8ef3d1ab1c6a1e3d393af9d169ad3677f9299287a0e1e) with a proven value at risk of 0.036, the owner [approved it in the dashboard](https://stellar.expert/explorer/testnet/tx/7f2a943a1522c39d12e7cc3a2895df3750a69fdaa772349843c0f12870262842), and the 400 went into Blend and started earning.

**The bills loop, run live:** the owners used the Telegram bot to [reject a lookalike payment](https://stellar.expert/explorer/testnet/tx/0a4092a0da2834ec948639cced3f32a7524fdf6bf9409fd07f6eba99493f88d8) and [block that payee](https://stellar.expert/explorer/testnet/tx/16859be81716ca20d46d9f4967650163a50fa10383b351d78a63a52899f9b708) on the vault. Claude held a phishing invoice while the agent paid a routine bill ([details](docs/DETAILS.md#deferral-and-claude-run-live)).

## Architecture

```mermaid
flowchart LR
  subgraph People
    O["Owners<br/>dashboard · 2-of-3 council"]
    G["Guardian<br/>Telegram"]
  end
  subgraph GH["GitHub Actions"]
    A["Bills round, every 15 minutes<br/>agent key · checks · Claude Haiku review"]
    P["Prove job<br/>no keys · RISC Zero prover"]
    I["Invest job<br/>agent key · pays nothing"]
    A -. "then" .-> P -- "proofs file" --> I
  end
  W["Cloudflare Worker<br/>Telegram bot"]
  subgraph Stellar["Stellar testnet (Soroban)"]
    R["Register<br/>vaults the agent serves"]
    VB["Bills vault<br/>Circle USDC · caps · buffer"]
    VS["Savings vault<br/>Blend test USDC"]
    RG["Risk gate<br/>evenly spaced price window"]
    RF["Reflector<br/>price oracle"]
    VF["RISC Zero verifier<br/>Groth16"]
    BA["Blend adapter"] --> BP["Blend pool"]
    CC["Circle CCTP V2"]
  end
  EVM["Ethereum, Arbitrum, Base Sepolia"]

  A -- "reads" --> R
  A -- "pay · propose" --> VB
  I -- "record prices" --> RG
  RF --> RG
  P -- "reads window" --> RG
  I -- "propose_invest + proof" --> VS
  A -- "recall for bills" --> VS
  VS -- "rebuilds journal from" --> RG
  VS -- "checks proof" --> VF
  VS -- "lends only after approval" --> BA
  O -- "approve · reject · set rules" --> VB
  O -- "approve_invest" --> VS
  G --> W -- "pause · block · reject" --> VB
  A -- "alerts" --> W
  VB <--> CC <--> EVM
```

The agent's key can only make the calls the vaults allow; the owners hold every other power. Bills go first: investing runs in its own workflow after each bills round, so no payment waits for a proof, which can take 17 minutes. Proving runs in a job that never sees a key, and the vault checks each proof against prices it recorded itself, so the agent cannot choose the data a proof covers.

## Which deployed vault shows each capability

The same list, with every transaction, is [`deployments/showcase.json`](deployments/showcase.json); `npm run tour` checks it.

| Capability | Vault | How it ran |
|---|---|---|
| Agent proves value at risk, proposes an investment; owner approves; cash goes to Blend | **Savings** `CBFK7Q…5BQN` | By the scheduled agent |
| The same for a second company created in the app ([`7f2a943a…`](https://stellar.expert/explorer/testnet/tx/7f2a943a1522c39d12e7cc3a2895df3750a69fdaa772349843c0f12870262842)) | Feliex Savings `CBJNEE…UQ6C` | By the scheduled agent; approved in the dashboard |
| Forged, reused, mismatched and over-limit proofs refused, each with one exact error | **Savings** `CBFK7Q…5BQN` | `npm run demo-proof-invest` |
| Pay listed bills alone, inside the limits | First bills vault `CCCOVM…4LCJ` | By the scheduled agent |
| First payment approved by the council; then Claude reviews the payee's next bill and the agent pays it alone ([`d44b858c…`](https://stellar.expert/explorer/testnet/tx/d44b858c1dc526092383c19b19e94ba4508c0671f11f4b2844f2045ee4dbcff4)) | **Bills** `CAFGKB…W3RZ` | By the scheduled agent |
| Hold doubtful bills for the owners | **Bills** `CAFGKB…W3RZ` | By the scheduled agent |
| Telegram guardian rejects a lookalike payment, blocks the payee | First bills vault `CCCOVM…4LCJ` | The owners, from Telegram |
| Owners' council (2 of 3) replaces the agent key by vote | First bills vault `CCCOVM…4LCJ` | The council |
| Council moves the company to a fresh vault on the newest code | **Bills** `CAFGKB…W3RZ` | `npm run new-bills-vault` |
| A stolen agent key: 13 attacks refused | First bills vault `CCCOVM…4LCJ` | `npm run attack` (simulation) |
| USDC round trip with Ethereum Sepolia (Circle CCTP) | First bills vault `CCCOVM…4LCJ` | `npm run cctp` |
| A new payee's first payment goes to the owner; after approval the agent pays the next ones alone | `CD4RIR…4SIU` | `npm run demo-defer` |
| Deferral: a bill waits for cash rather than break the buffer | `CAUGSQ…XC3N` | `npm run demo-defer` |
| Claude reviews payments inside a round: one paid, two held | `CBURH4…A4KX` | `demo-review-round.ts` |
| A rejected bill cannot be proposed again | `CBTDJD…GNK7` | `demo-reject.ts` |
| Council hands a vault to a buyer by vote | `CBIA2D…CPJG` | `npm run deploy-council` |
| Founder creates, names and links a company from the browser | `CDXSDG…BJRM` | The dashboard |

Each one-off demo ran on its own fresh vault, so one demo's state could not hide another's result. **Bills** and **Savings** are the live company. The live bills vault was created on 24 Dec 2026 from the newest vault code: a deployed vault keeps its code, so the council moved the company to a fresh one, vote by vote ([the steps](docs/DETAILS.md#moving-to-a-fresh-bills-vault)). The **first bills vault** is retired: its cash moved, its agent key ended, its history still on chain.

## Why the agent cannot go rogue

| Key | Can | Cannot |
|---|---|---|
| **Agent** | Pay a listed bill by its number, when due, to an approved payee, inside the per-payment cap, the 24-hour budget and the cash buffer. Propose to the owners. Propose an investment, only with a valid, unused proof over fresh prices. Recall savings from a destination the owners allowed. | Choose a payee or an amount, pay twice, change a rule, approve anything, withdraw. Its key also expires after 90 days. The agent software also refuses to sign anything beyond the one vault call it means to make, and serves only contracts running known Fisc vault code. |
| **Guardian** (Telegram) | Pause, block a payee, reject a proposal. | Anything that loosens a rule. |
| **Owners** (council, 2 of 3) | Everything: list bills, approve payees and proposals, set limits, approve investments. | Pay a blocked payee, or approve an investment on prices over 2 hours old. |

Before paying alone, the agent also runs off-chain checks: a payee never paid before, lookalike names, address poisoning, pressure words, possible duplicates, and amounts more than 25% above usual. A payee's payment history comes from the chain: payments the owners approved are read from the vault, and payments the agent made alone from its own account's transactions ([`ownpay.ts`](agent/src/ownpay.ts)). The agent's saved file is only a copy: if it is lost, the next round rebuilds it, and until it can, it pays nothing. Claude Haiku 5.5 reviews each payment too, and the scheduled agent requires it: with no key, an error, no answer or an unclear one, the payment goes to the owners. Both can only turn a payment into a proposal, never the reverse. Fisc uses Claude Haiku 5.5 only.

## What runs together, and what was run on its own

| | How it ran |
|---|---|
| Bills: pay, defer, check, Claude review, propose, Telegram alerts | **The live system.** The scheduled agent, every 15 minutes, on every registered vault. |
| Savings: record prices, prove, propose; then the owner approves | **The live system.** The same agent, in its own run after each bills round ([`invest.yml`](.github/workflows/invest.yml)), so bills never wait for a proof. On GitHub that run builds the RISC Zero prover once (cached) and runs the final Groth16 step in Docker. The owner approves from the dashboard's Approvals page or with the council; the guardian can reject from Telegram. `demo-proof-invest` and its proving workflow exist only to show the attacks being refused. The guest program is built reproducibly in RISC Zero's Docker builder ([`build-guest.yml`](.github/workflows/build-guest.yml)), so anyone can rebuild it and get the image ID the vault trusts. |
| Storage renewal (keeps every vault's data from expiring) | **The live system**, once a day in a bills round. |
| Telegram guardian | **Live.** A Cloudflare Worker answers commands at once, for up to ten companies per chat. `/pending` lists bills and investments waiting; Reject works there, while Approve only explains where the owners sign, and warns when a bill looks like a fake. Only the person who linked a chat can command it; its webhook, alert and setup routes each need a secret derived from the bot token. |
| Cross-chain USDC (Circle CCTP) with Ethereum, Arbitrum and Base Sepolia | **Run on its own**, both directions, with `npm run cctp`. The agent does not start transfers. |
| Council handover, multisig to council, invoice reader, CSV import, stolen-key attack suite | **Run on their own** on testnet ([details](docs/DETAILS.md)). |

## Security status: not audited

Fisc has **not had a security audit**. What exists:

- **Tests (299):** 85 contract tests (vault 44, council 8, risk gate 12, Blend adapter 15, alert link 2, profile 4), 135 agent (including the CCTP evidence decoders, on the real receipts), 52 dashboard, 15 Worker, and 12 for the proof's maths.
- **Property tests** ([`props.rs`](contracts/vault/src/props.rs)): 512 new random sequences on every run of deposits, bills, payments, proposals, loans, recalls and governance changes (new owner, agent, guardian, limits, payees, pause), called by the right person, the wrong one, or someone posing as the right one. After every call the vault must agree with a separately written model of the rules: what it accepts, every balance and role, and no money made or lost. Seven bugs planted in the vault were all caught.
- **Blend failure tests** ([`blend_failures.rs`](contracts/blend-adapter/src/blend_failures.rs)): Blend's own contracts, the same pool code as on testnet, with too little cash to withdraw, a dead or stale price oracle, a frozen pool, a disabled asset, a full supply cap and changed rates. Money is never lost track of, and a refused call moves nothing.
- **Deployed code check** (`npm run verify-wasm`, and on every push): rebuilds every contract from its commit and compares SHA-256 hashes with the chain, for Fisc's contracts and for every vault anyone has registered.
- **Duplicate invoices** ([`duplicate.test.ts`](agent/src/duplicate.test.ts)): one invoice sent again with its number, amount, date, account or supplier changed, hidden characters, look-alike letters, and 5,000 random disguises. The dashboard warns before the bill is added; the agent hands a copy to the owners instead of paying it, comparing with every bill the vault has ever listed.
- **Fuzz and mutation tests** (seeded, so any failure replays):
  - *Vault:* 300 random sequences of bills, payments, time jumps, withdrawals, deposits and pauses. After every step, a payment that went through kept every limit and a refused one moved nothing (353 paid, 3,823 refused).
  - *Agent:* 20,000 generated bills: it pays alone only when the vault says Ok, the payee has been paid before and no warning sign is present, and every disguised payee name, poisoned address and pressure phrase is caught. 20,000 savings states: it never invests cash that bills need, and never recalls more than is needed or held. 5,000 random signing requests: it signs exactly those that are one allowed call to its own vault.
  - *Proof:* the Rust code the zkVM guest runs gives the agent's answers on 400 generated windows (value at risk, spacing, window hash). 20,000 damaged windows (a gap, a repeat, a swap, a shifted time) never pass the guest's check, and any change to a proof's input changes its journal.
  - *Mutation:* thousands of one-field changes to the real CCTP receipts (token, amount, depositor, recipient, nonce, sender, domain, issuer, duplicated or missing events), and to a prepared proof's input. None is accepted as the original. This found one weakness, now fixed: the decoder read an address without checking the 12 zero bytes in front of it.
- **Bounded by design:** at most 50 active bills and 50 proposals waiting for the owners, so neither a stolen agent key nor years of use can bury the owners or make payments costlier. The bill and proposal lists return everything open plus the 50 newest closed records; older ones stay readable one by one.
- **CI on every push:** runs all of these, builds the real prover, checks its image ID against the one the vaults trust, and proves a real price window.
- **Live negative tests:** a stolen agent key is refused on every attempt. A forged, reused, mismatched or over-limit proof is refused, each with one exact expected error.
- **Five strict source reviews**, all findings fixed or answered: [docs/REVIEWS.md](docs/REVIEWS.md).
- **An internal security review** (22 Dec 2026, not independent). Report: [docs/SECURITY_REVIEW.md](docs/SECURITY_REVIEW.md).
  - **High, fixed:** the 15-minute agent could have been made to sign into attacker code registered as a vault. It now refuses any signature beyond the one vault call it means to make, and serves only known vault code.
  - **Low, fixed:** `recall` limited to allowed destinations (new vault code); keep-alive renews savings positions; the Worker's setup route needs a key and secrets compare in full (deployed); CI actions pinned to exact commits, and the prover runs without secrets in its environment.
  - **Medium, fixed:** the prover now runs in its own CI job with no secrets, and its installer runs only if its checksum matches (in every workflow that installs it). The agent's job never installs it; it receives only a file of proofs, and uses one only for the exact price window and amount it was made for.
  - **Uneven price windows, fixed in the proof itself:** the zkVM guest now refuses a window that is not one price per 5-minute period, and the savings vault's new price recorder ([`CCWGF5…VIUA`](https://stellar.expert/explorer/testnet/contract/CCWGF5KN53TK7ZXOIUK5G3AQEKAMZJXGKMFA3P7FF26KUOXRYGDEVIUA)) keeps its window evenly spaced on chain. The owner switched the vault to that recorder and guest image `1105add3…` ([tx](https://stellar.expert/explorer/testnet/tx/4d5c8fa7a70fe5a12dac71d76ba1be1be66bf82cc13dfe0edee90a0088c99e8e)). A real proof from the new guest passes the on-chain verifier; the same seal claiming the old image or another journal is refused. Record: [`deployments/testnet-risk-v2.json`](deployments/testnet-risk-v2.json).
  - **Reliability, fixed:** if the agent cannot read the vault's cash or savings, it stops the savings step and says so; it never treats an unreadable position as empty. A busy Stellar server is asked again before the agent gives up on a read, for about a minute on the read every run starts with; a payment is never sent twice.

Passing tests and CI shows the code does what the tests check. It does not show the tests cover everything. Before real money: an external audit of the vault, council and risk-gate contracts, and of the RISC Zero guest.

**Known limits:**
- If the owners approve a fraudster's account and list their bill, the agent can pay it inside the caps.
- Soroban contracts are not upgraded by changing the source, so each live vault keeps the code it was deployed with ([which vault runs which code](docs/REVIEWS.md#which-code-each-live-vault-runs)).
- A proof is not tied to one vault: another vault with the same settings could use the same proof once.
- Mainnet is not done.

## Look around

```bash
cd web && npm ci && npm run dev    # http://localhost:5173, "Look around the demo company": read-only, no wallet
cd agent && npm ci && FISC_VAULT=CAFGKB3TQZDBS36V27JCBK6CPZDUXGW32IL3VQWQWA6KHQMPC6OPW3RZ npm run status
```

![A walk through the dashboard: the bills vault's overview, approvals, activity, payees and rules, then the savings vault and its proof-backed investments](docs/images/dashboard.gif)

To deploy your own copy and run every step yourself (testnet, no keys of your own), see [docs/DETAILS.md → How to run](docs/DETAILS.md#how-to-run).

## More

- [docs/DETAILS.md](docs/DETAILS.md): architecture, every rule, every live run with its transactions, the dashboard, the full run guide, layout.
- [docs/SECURITY_REVIEW.md](docs/SECURITY_REVIEW.md): the internal security review, its findings and their status.
- [docs/REVIEWS.md](docs/REVIEWS.md): the five reviews, each finding's verdict and fix, and which code each live vault runs.
- [deployments/](deployments): every address and deploy transaction.

| Folder | What |
|---|---|
| `contracts/` | The Soroban contracts: vault, council, risk gate, Blend adapter, alert link, profile (register) |
| `agent/` | The agent (Node): rounds, checks, Claude, proofs, keep-alive, CCTP, demos |
| `prover/` | The RISC Zero guest (value at risk) and its prover |
| `worker/` | The Telegram guardian (Cloudflare Worker) |
| `web/` | The owners' dashboard |

## License

MIT. See [LICENSE](LICENSE).
