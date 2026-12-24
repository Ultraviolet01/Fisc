# Independent reviews: findings and fixes

Five strict source reviews (21 December 2026) and what each finding led to. **These were reviews, not a security audit**: see [Security status](../README.md#security-status-not-audited).


A strict review of the repository (21 December 2026) raised nine findings. Each one was checked against the code. The table says what was found and what changed. Every fix has a test, and `npm run verify` passes.

| Finding | Verdict | Fix |
|---|---|---|
| Storage expiry: views don't renew bills, payees, proposals, the register or council instances | **Confirmed.** Entries are renewed only when written. An archived entry must be restored before a call can read it, so a bill could stop being payable until someone restored it. | [`agent/src/keepalive.ts`](../agent/src/keepalive.ts): once a day the agent renews every entry it relies on (vault instances and code, bills, payees, proposals, the register, the alert links, owning councils) with Stellar's own `ExtendFootprintTTL` operation. That needs no authority and also covers the live vaults deployed before this. First run: 53 entries checked, 52 renewed ([1](https://stellar.expert/explorer/testnet/tx/a9b5a590b5329d185b4f978d3c635f1aefe3fe33b3e970207326ff5f569b01cb), [2](https://stellar.expert/explorer/testnet/tx/7393ad7e63382718d3edfa6a3450e3561a0c6a741b34a3dba58baf0ec3ddfb74), [3](https://stellar.expert/explorer/testnet/tx/34353f6c15e4527745bdc1fbe4cbf52148eab7035c4579ee7d448a3a0d99e71a)). 3 tests. |
| Risk gate replay: the same proof can make a second approval | **Confirmed** (the vault's own proof path already spent proofs; the separate gate did not). | The gate records each proof's journal digest and refuses it again (`ProofUsed`, #11). Regression test: the same proof after a completed move. |
| Investment approval on stale prices | **Confirmed.** `approve_invest` allowed 24 hours from the proposal. | Approval must come within 2 hours of the proof's newest price (`prices_at` on the proposal; tightened from 6 hours in the third review); after that the agent has to prove again. Test: `an_investment_cannot_be_approved_on_old_prices`. |
| `due_soon` counts a recurring bill once | **Confirmed.** A weekly bill fell due twice in the 14-day horizon but was reserved once. | Every installment inside the horizon is reserved. Test: `a_weekly_bill_reserves_every_installment_inside_the_horizon`. |
| Recurring bills catch up alone | **Confirmed.** Each round could pay one more missed installment. | Policy: a bill more than one installment behind is `Arrears` (check 10). The agent can only propose it, and the owners approve each missed installment. Once one installment behind, it's ordinary again. Test: `arrears_go_to_the_owners_one_installment_at_a_time`. |
| Telegram: any member of a linked group can command the vault | **Confirmed** (application level; the contract still limits the guardian key to tightening). | The Worker records who used the owners' link and runs commands only from that Telegram user. A chat linked before this works only as a private chat with its own user. Tests: `only the person who linked the chat may command it`. |
| Scheduled agent has no savings target outside the main vault | **Confirmed.** | A registered vault that holds Blend's test USDC and has allowed the Blend adapter gets it as its target (new `allowed` view). Investing still needs a proof and the owners' approval. The Circle-USDC bills vault keeps its cash on purpose, since Blend's testnet pool takes no other token. |
| CCTP amount rounded through floating point | **Confirmed.** | Amounts are parsed exactly as integers (`stellarUnits`). A 7th decimal is refused, not rounded. Test. |
| Prover not built in CI | **Confirmed.** | A `prover` CI job builds the real prover, checks the image ID against the one the vaults trust, proves a real testnet window and checks the proven VaR equals the core's. |

Noted, not changed: the payment-history spike check and the address-lookalike check are warnings that hold a payment for the owners, not guarantees. The vault's caps are the hard limits. The payment history is a local cache (carried between GitHub runs), so losing it only weakens the spike warning. (Changed on 24 Dec 2026: the history is now rebuilt from the chain if that copy is lost, [`ownpay.ts`](../agent/src/ownpay.ts).)

### Second review

A second strict review of commit `310218e` raised six more findings. Each was checked the same way.

| Finding | Verdict | Fix |
|---|---|---|
| Telegram: a used link code, sent again in the same group by another member, takes the group over | **Confirmed.** The Worker checked the chat but not the person. | A used code is refused unless it comes from the same chat **and** the same Telegram user who first used it (`linkRefusal`). Test: `a used link cannot be replayed by another member of the same group`. **The Worker must be redeployed for this.** |
| An expired investment proposal blocks the agent forever; the alert said "lapses after 24 hours" | **Confirmed.** `open_investment` still returned a proposal that could no longer be approved. | `open_investment` returns nothing once the approval window (now 2 hours) has passed since the proof's newest price, and the agent ignores such a proposal on older vault code too (`investDeadline`). The alert now names the exact time it lapses (UTC). Tests: `an_expired_investment_proposal_stops_waiting` and the agent's deadline test. |
| Keep-alive misses the risk gate, and nothing records prices on a schedule | **Confirmed.** | The daily renewal now also covers each vault's price recorder and verifier. Before proving, the agent records fresh Reflector prices on the gate if the newest is over 30 minutes old (`record` is open to anyone), and skips the proof if prices are still over 2 hours old. Test: the round records before proving. `npm run keepalive` runs it by hand: 57 entries checked, shortest time to live about 31 days. |
| The RISC Zero gate is not wired to the scheduled agent (`gate.approve` is never called) | **Partly wrong.** Current vaults don't use the gate's `approve` route. They read prices from it, check the proof in `propose_invest`, and the owners approve. The scheduled agent already proves and proposes ([`round.ts`](../agent/src/round.ts)). `gate.approve` and `invest()` serve only the first lending vault, deployed before proof gating, and `demo-risk.ts` demonstrates that vault. | Comments in [`demo-risk.ts`](../agent/src/demo-risk.ts) and `invest()` say so. The real gap was price recording (row above). |
| `due_soon` reserves at most 64 installments | **Confirmed.** An hourly bill under-reserved over a 14-day horizon. | The count is computed, not looped, and an overflow refuses the move rather than under-reserving. Test: `an_hourly_bill_reserves_every_installment_not_just_64` (336 installments). |
| Archived entries are renewed, never restored | **Confirmed.** `ExtendFootprintTTL` cannot touch an archived entry. | The keep-alive restores any archived or missing entry with `RestoreFootprint` first, then renews it. |

### Third review

A third review of `02af736` raised three findings. All three were confirmed and fixed.

| Finding | Verdict | Fix |
|---|---|---|
| Approval accepts prices older than a proof may use (2-hour price limit, 6-hour approval window) | **Confirmed.** | The approval window is now the price limit itself (`INVEST_TTL_SECS = MAX_PRICE_AGE_SECS`, 2 hours), so money never moves on prices older than a proof is allowed to use. To leave the owners time, the agent records prices when its newest is 10 minutes old and proves only on prices under 30 minutes old, which leaves at least 90 minutes to approve. Tests: `an_investment_cannot_be_approved_on_old_prices` (refused at exactly 2 hours) and `an_investment_approved_on_fresh_prices_moves`. |
| Keep-alive restoration: capped at 20, failures swallowed, the day marked done anyway | **Confirmed.** | Every archived entry is restored, with no cap. The RPC returns archived entries with a past time to live, so those are the ones restored. An entry it doesn't return was never created (a payee with no bill), so nothing is attempted for it. That removes the starvation case. Unreadable entries and failed restores or renewals are listed; while any remain the daily stamp is not written, so the next round tries again, and `npm run keepalive` exits non-zero. Test with a simulated RPC: 25 archived (past the old cap), 1 failing restore, 3 never created. Checks 24 restored, 3 skipped, 1 reported and renewal of the rest. |
| The agent can still call `invest()`, which current vault code does not have | **Confirmed.** | Removed from the scheduled round. A vault without a risk policy now keeps its spare cash and says why; current code refuses to invest without one anyway. `invest()` stays only in the client for the first lending vault's demo. |

### Fourth review

| Finding | Verdict | Fix |
|---|---|---|
| Keep-alive ignores a contract-code entry it could not read | **Confirmed.** | An unreadable code entry is now listed in `failed`, so the day is not marked done. Test with a simulated RPC. |
| Owners' vault lists are renewed only for vaults this agent serves | **Confirmed.** | The keep-alive reads the owner of every registered vault and renews each owner's `Owned` list. |
| A price dated after the current ledger passes the freshness check | **Confirmed** (hardening; Reflector has not done this). | The vault and the gate refuse a newest price later than the ledger time (`StalePrices`). There is no tolerance, because both read prices the gate itself recorded from Reflector. Tests in both, each shown to fail without the fix. |
| README still said 24 hours in two places | **Confirmed.** | Corrected, and each rule now names the code it applies to (table below). |

### Fifth review

| Finding | Verdict | Fix |
|---|---|---|
| Keep-alive: an unreadable owner was only logged | **Confirmed.** | Each unreadable owner goes into `failed`, so the daily stamp is not written and the next round tries again. |
| The proof demo counted any error as a refusal, and only printed an unexpected acceptance | **Confirmed**, and worse than stated. With the strict check, two "refusals" turned out to come from the spare-cash cap (`#20`), not from the proof. The vault held a stroop under 200 after an earlier recall, so "twice the amount" and "reuse" never reached the verifier or the spent-proof check. | `refused()` now passes only on the exact expected error, and stops the demo on acceptance, an RPC failure or any other error. The demo keeps at least twice the test amount in the vault. The amount-mismatch test uses an amount the vault can afford (50 of the proven 100). Probing the verifier directly also showed that a "refusal" from a call that never reached the contract (a missing account) looked like a rejection before this. |
| A forged copy of the proof was prepared but never sent | **Confirmed.** | Sent now, before the real proposal (after it, the spent-proof check answers first): refused with `Error(Crypto, InvalidInput)`. |
| `deployments/testnet.json` paired the new code hash with the old vault | **Confirmed.** | Two fields: `vault_wasm_hash` (`2b3743cd…`, the live bills vault's code, read from the chain) and `new_vault_wasm_hash` (`69845ddb…`, what new vaults are created from). |

### Which code each live vault runs

Soroban contracts are not upgraded by changing the source. Each vault keeps the code it was deployed with. These are the deployed code hashes, read from the chain on 21 Dec 2026, with the bills vault as replaced on 24 Dec 2026:

| Vault | Deployed code | Investing rules it enforces |
|---|---|---|
| Bills vault `CAFGKB…` (Circle USDC) | `7d097a1c…` | All the current rules, plus the caps of 50 active bills and 50 open proposals. It keeps its cash: Blend takes no Circle USDC. |
| First bills vault `CCCOVM…` (retired: emptied, agent key ended), lending vault `CDTQLG…`, founder vault `CDXSDG…` | `2b3743cd…` | From before proof gating. The lending vault invests only through the gate's own `approve` route. |
| Proof-approval demo vault `CBFK7Q…` (current) | `69845ddb…` | The current rules without the 50-item caps (row below). Run live on 21 Dec 2026, see the investing row above. |
| Previous demo vault `CBUD2N…` (emptied) | `b40b405b…` | Proof checked by the vault, owners approve within **24 hours of the proposal**. No arrears check, `due_soon` counts each bill once. |
| Every vault created from now on | `7d097a1c…` (`new_vault_wasm_hash` in [`deployments/testnet.json`](../deployments/testnet.json)) | Everything in the four review tables: approval within **2 hours of the proof's newest price**, future-dated prices refused, arrears go to the owners, every installment reserved; at most 50 active bills and 50 open proposals. |

The live price recorder `CAEIVZ…` also keeps its deployed code. The newest-price checks that matter for current vaults run in the vault itself, so they apply to new vaults regardless.


### Checking that the deployed code is this code

`npm run verify-wasm` rebuilds every contract from the commit it was deployed from, with Rust 1.97.0 and Stellar CLI 30.1.0, and compares SHA-256 hashes with testnet. [`deployments/code.json`](../deployments/code.json) lists each build and its commit. It checks every contract in `deployments/`, that today's source still builds to the code new vaults get, and every vault in the on-chain register, founders' vaults included. Three contracts are not Fisc's (Blend's pool, Reflector's oracle, RISC Zero's verifier): those are named, and their hashes pinned. CI runs it on every push. It proves the chain runs this source; whether the source is right is what the reviews and tests are for, and the reviews were internal.

### A known limit of the Blend adapter

If a pool took a deposit and credited no shares for it, the deployed adapter would not notice, and that deposit would be lost. Blend's own pool refuses such a deposit (tested with its real code), the owners choose the pool and approve every deposit, so a dishonest pool can cost at most the deposits they approved. Test: `a_dishonest_pool_can_cost_at_most_the_deposit_the_owners_approved`.
