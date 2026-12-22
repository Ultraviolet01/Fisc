# Internal security review, 22 December 2026

**This is not an independent audit.** It was done by the same assistant that wrote much of the code, so it shares the code's blind spots. It does not replace an external audit before real money. What it covers: every contract entry point and its authorisation, the agent's signing path, the Telegram Worker, the dashboard's local invoice reader, and the CI workflows. It does not cover: the RISC Zero guest's maths against a formal specification, Blend's or Reflector's own contracts, or the Soroban host.

## Findings

| # | Severity | Finding | Status |
|---|---|---|---|
| H1 | **High** | **The scheduled agent could be made to sign into attacker code.** Registering a vault (`profile.set_name`) needs only the authority of whatever the contract reports as its `owner()`. So anyone could register a contract, or a genuine vault, naming Fisc's agent key. The agent signs as the transaction's source account, which authorises every call the simulation records, including ones nested inside a fake vault, or inside a price recorder, verifier or savings target an attacker's genuine vault points to. Such code could move the agent account's XLM, its fee money for every vault. | **Fixed (agent).** (1) Before signing, the agent checks every authorisation the transaction would carry (`agent/src/authguard.ts`). Each must be a call to the contract it means to call, with nothing nested under it, which is exactly what genuine vault calls need. Anything else is refused unsigned. (2) The agent serves only contracts running known Fisc vault code (`known_vault_wasm` in `deployments/testnet.json`), and does not even read others. Tests: 5 in `authguard.test.ts`. Checked live: a real simulated `recall` passes the guard, and all three live vaults are recognised. |
| M1 | Medium | **CI supply chain around the agent's key.** The agent job installs RISC Zero with `curl \| bash`, used actions pinned only by tag, and ran the prover with the whole environment, including `AGENT_SECRET`. | **Partly fixed.** Every action is pinned to a commit hash, and the prover now gets a minimal environment with no secrets. **Remaining:** a compromised toolchain still runs in the same job as the key, and a process can read its parent's environment. Recommended: build and run the prover in a job that holds no secrets and hand over only the proof; verify the installer's checksum. |
| L1 | Low | `recall` called any contract the agent named, not just one the owners allowed. No funds were at risk, since the vault grants it nothing and checks the balance rose by exactly the amount, but it could emit misleading `recall` events. | **Fixed in new vault code** (`15148ffb…`): only a destination the owners allowed at some point, so money can always come home. Test: `recall_only_calls_a_destination_the_owners_named`. Live vaults keep their code; H1's guard covers the agent there. |
| L2 | Low | A vault's share record in the Blend adapter, and the adapter itself, were renewed only on deposit or withdrawal, so an idle position's record could expire. | **Fixed:** the daily keep-alive now renews both for every position. |
| L3 | Low | The Worker's `/setup` needed no secret. It could only re-register the same webhook, so it was harmless, but open. | **Fixed:** it needs `?key=` the derived secret. **Needs a Worker redeploy.** |
| L4 | Low | The Worker compared secrets with `!==`, which can stop early. | **Fixed:** whole-string comparison (`sameSecret`), tested. **Needs a Worker redeploy.** |
| L5 | Low | Anyone can fill the register with fake vaults, which makes each round longer. | **Mitigated:** the agent skips unknown code after one read. A contract cannot read another contract's code hash, so the register itself cannot filter them. |
| I1 | Info | A proof's journal binds the price window, amount, limit, lag and value at risk, not the vault or the target. Each vault spends a proof once; another vault with the same settings could also use it. | Accepted: the proof is a statement about prices and an amount, true for anyone. |
| I2 | Info | The price recorder skips a period Reflector has no price for, so the window can have gaps, and value at risk is then computed over uneven steps. | Open. Recommended: refuse windows with gaps in the guest. |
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
- **Dashboard invoice reader:** runs on the local dev server and refuses other sites' requests.

## Recommended before real money

1. An external audit of the vault, council, risk gate and Blend adapter, and of the RISC Zero guest (finding I2 included).
2. Proving in a job without secrets (M1).
3. Upgradeable or migratable vaults, so fixes like L1 reach existing ones.
