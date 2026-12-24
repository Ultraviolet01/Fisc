# Internal security review, 22 December 2026

**This is not an independent audit.** It was done by the same assistant that wrote much of the code, so it shares the code's blind spots. It does not replace an external audit before real money. What it covers: every contract entry point and its authorisation, the agent's signing path, the Telegram Worker, the dashboard's local invoice reader, and the CI workflows. It does not cover: the RISC Zero guest's maths against a formal specification, Blend's or Reflector's own contracts, or the Soroban host.

## Findings

| # | Severity | Finding | Status |
|---|---|---|---|
| H1 | **High** | **The scheduled agent could be made to sign into attacker code.** Registering a vault (`profile.set_name`) needs only the authority of whatever the contract reports as its `owner()`. So anyone could register a contract, or a genuine vault, naming Fisc's agent key. The agent signs as the transaction's source account, which authorises every call the simulation records, including ones nested inside a fake vault, or inside a price recorder, verifier or savings target an attacker's genuine vault points to. Such code could move the agent account's XLM, its fee money for every vault. | **Fixed (agent).** (1) Before signing, the agent checks every authorisation the transaction would carry (`agent/src/authguard.ts`). Each must be a call to the contract it means to call, with nothing nested under it, which is exactly what genuine vault calls need. Anything else is refused unsigned. (2) The agent serves only contracts running known Fisc vault code (`known_vault_wasm` in `deployments/testnet.json`), and does not even read others. Tests: 5 in `authguard.test.ts`. Checked live: a real simulated `recall` passes the guard, and all three live vaults are recognised. |
| M1 | Medium | **CI supply chain around the agent's key.** The agent job installs RISC Zero with `curl \| bash`, used actions pinned only by tag, and ran the prover with the whole environment, including `AGENT_SECRET`. | **Fixed.** Every action is pinned to a commit hash. The prover now runs in its own job (`prove`, since 24 Dec in `.github/workflows/invest.yml`) that holds no secrets, has a read-only token and does not keep git credentials; the installer runs only if its sha256 matches the reviewed script, in all three workflows that install it (`invest.yml`, `ci.yml`, `prove-demo.yml`). The jobs with the agent's key (`round`, `invest`) never installs or runs the prover: `invest` downloads only `proofs.json`, and uses a proof only for the exact price window and amount it was made for (`agent/src/risk.ts`, tests in `proofs.test.ts`). A forged proof there would still be refused by the on-chain verifier. **Residual:** the jobs share the repository's Actions cache, so a compromised prover job could plant a fake payment-history file, which only feeds the off-chain "far above usual" check. It cannot reach the key. |
| L1 | Low | `recall` called any contract the agent named, not just one the owners allowed. No funds were at risk, since the vault grants it nothing and checks the balance rose by exactly the amount, but it could emit misleading `recall` events. | **Fixed in new vault code** (`15148ffb…`): only a destination the owners allowed at some point, so money can always come home. Test: `recall_only_calls_a_destination_the_owners_named`. Live vaults keep their code; H1's guard covers the agent there. |
| L2 | Low | A vault's share record in the Blend adapter, and the adapter itself, were renewed only on deposit or withdrawal, so an idle position's record could expire. | **Fixed:** the daily keep-alive now renews both for every position. |
| L3 | Low | The Worker's `/setup` needed no secret. It could only re-register the same webhook, so it was harmless, but open. | **Fixed:** it needs `?key=` the derived secret. Deployed. |
| L4 | Low | The Worker compared secrets with `!==`, which can stop early. | **Fixed:** whole-string comparison (`sameSecret`), tested. Deployed. |
| R1 | Medium (reliability) | Found by an outside review: the savings step read an unreadable savings position as "nothing invested", so it could skip a recall that upcoming bills needed. | **Fixed:** the step stops, reports, alerts, and retries next round (`round.test.ts`). |
| L5 | Low | Anyone can fill the register with fake vaults, which makes each round longer. | **Mitigated:** the agent skips unknown code after one read. A contract cannot read another contract's code hash, so the register itself cannot filter them. |
| I1 | Info | A proof's journal binds the price window, amount, limit, lag and value at risk, not the vault or the target. Each vault spends a proof once; another vault with the same settings could also use it. | Accepted: the proof is a statement about prices and an amount, true for anyone. |
| I2 | Low | The price recorder skipped a period Reflector had no price for, so the window could have gaps. `lag` counts points, so a 12-step return could then span more than an hour. | **Fixed, and enforced by the proof itself.** (1) **In the proof:** `check` in `prover/core`, which the zkVM guest runs, refuses any window that is not one period per point (missing, repeated, out-of-order or irregular timestamps; tested). The new guest was built in RISC Zero's Docker builder by `.github/workflows/build-guest.yml`, so anyone can rebuild it and get the same image ID: `1105add3…2630`. (2) **On chain:** a new gate (`CCWGF5…VIUA`) keeps its window evenly spaced: `record` stops at the first missing period and starts again after a gap (2 tests, both failing on the old code). (3) **Live:** the savings vault's owner switched its risk policy to that gate and image (tx `4d5c8fa7…`, `deployments/testnet-risk-v2.json`). The vault rebuilds each proof's journal from the gate's window, so a proof over any other price list is refused. `npm run tour` checks the vault trusts exactly this gate and image, and that the gate's window is evenly spaced right now. The agent and the prover host also refuse uneven windows, before any proving starts. |
| I3 | Info | If Blend's pool is fully lent out, a recall can fail. | By design the vault keeps 14 days of bills liquid; investing uses only spare cash above that. |
| I4 | Info | The owners can override every limit (approve any proposal, withdraw). | By design. The 2-of-3 council is the mitigation for one stolen owner key. |

## Checked and found sound

- **Vault:**
  - Every entry point checks the right key: agent, owner, owner-or-guardian.
  - The agent key's expiry is enforced.
  - The agent names only a bill number; payee and amount come from the owners' listing.
  - Approvals go stale when a bill is edited.
  - Investing: one open proposal at a time, approval within 2 hours of the newest price, and proofs spent once.
  - Future-dated or stale prices are refused.
  - Arithmetic is checked (`overflow-checks = true`).
  - A token transfer is authorised only for the exact amount, to the exact target.
- **Council:**
  - Approvals are counted against the current members.
  - A proposal is marked executed before its call runs.
  - Objections can reject early.
  - The threshold can never exceed the membership.
- **Blend adapter:**
  - No admin key.
  - Withdrawals pay only the caller and burn only the caller's shares.
  - Deposits credit exactly the shares Blend minted.
- **Profile and alert link:** only the vault's owner can name it or link a chat. H1 covers what "owner" can mean for a fake vault.
- **Telegram Worker:**
  - Telegram's calls and the agent's alerts are authenticated.
  - Only the person who linked a chat can command it.
  - Its guardian key can only make rules stricter, so a compromised Worker can pause, block or reject, but not move money.
- **Dashboard invoice reader:** runs on the local dev server and refuses other sites' requests. Added after this review: the live site runs the same reader as a Vercel function that holds only a Claude key, with size, length and rate limits.

## Recommended before real money

1. An external audit of the vault, council, risk gate and Blend adapter, and of the RISC Zero guest (including the spacing check in the guest, I2).
2. Upgradeable or migratable vaults, so fixes like L1 reach existing ones.

## Outside review claims checked and not adopted

- **"The tour reads the wrong `DepositForBurn` topic; `topics[1]` is the nonce."** That holds for CCTP **V1**, whose event begins `uint64 indexed nonce`. Fisc uses CCTP **V2**, whose `DepositForBurn` begins `address indexed burnToken` and has a different signature hash (`0x0c8c1cbd…`, which the tour matches, against V1's `0x2fa9ca89…`). On the real burn receipt, `topics[1]` is Sepolia USDC (`0x1c7d…7238`). Moving to `topics[2]` would have broken the check. The decoder is now its own module (`agent/src/cctpcheck.ts`), tested in CI on the real receipts and on tampered copies (`cctpcheck.test.ts`).
