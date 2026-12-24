// Wallets: the vault on Stellar, lending on Blend, the connected wallet, and USDC on other chains through Circle CCTP.
import { onlySaves } from "../savings";
import { LendingCard, LendingRules } from "./lending";

import { dueText, short } from "../model";
import { type PageProps, Amount, Head, VaultCard, accountUrl, amt, contractUrl, invested, usd, who } from "./shared";

/** The chains Fisc moves USDC to and from, with Circle's CCTP domain and the measured fast-transfer time. */
const CHAINS = [
  { name: "Ethereum Sepolia", domain: 0, fast: "about 45 s in" },
  { name: "Arbitrum Sepolia", domain: 3, fast: "about 50 s round trip" },
  { name: "Base Sepolia", domain: 6, fast: "about 55 s round trip" },
];

function ConnectedWallet({ p }: { p: PageProps }) {
  return (
    <section className="card card-pad connected">
      <div className="w-top">
        <b>{p.signer ? "Connected wallet" : "Viewing read-only"}</b>
        <span className={`pill ${p.signer ? "ok" : "muted"}`}>{p.signer ? (p.signer.kind === "freighter" ? "Freighter" : "Testnet key") : "No wallet"}</span>
      </div>
      {p.signer && <span className="mono">{p.signer.address}</span>}
      <span className="muted small">
        {p.role === "owner"
          ? onlySaves(p.snap)
            ? "You own this vault: your wallet approves each loan, and signs deposits and withdrawals."
            : "You own this vault: your wallet signs limits, payees, bills and approvals."
          : p.role === "member"
            ? "You sit on the owners' council: your changes are filed as proposals, and run once enough members approve."
            : p.role === "guardian"
              ? "You are the guardian: you can pause, block a payee or reject a proposal."
              : p.signer
                ? `This account has no role in this vault; its owner is ${who(p.snap.owner)}.`
                : "Nothing on these pages can sign."}
      </span>
      {p.onSignOut && (
        <button className={`btn ${p.signer ? "danger" : ""} sm`} style={{ alignSelf: "flex-start" }} onClick={p.onSignOut}>
          {p.signer ? "Disconnect wallet" : "Connect your wallet"}
        </button>
      )}
    </section>
  );
}

function CrossChainCard() {
  return (
    <section className="card card-pad evm-wallet">
      <div className="q-row">
        <b>USDC on other chains</b>
        <span className="tag">Circle CCTP</span>
      </div>
      <table className="table plain-t evm-chains">
        <tbody>
          {CHAINS.map((c) => (
            <tr key={c.name}>
              <td>{c.name}</td>
              <td className="muted small">domain {c.domain}</td>
              <td className="r small">
                {c.fast}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <span className="muted small">
        Circle burns USDC on one chain and mints it on the other: no bridge holds it. Fast mode lands in under a minute for a fee of about 0.01 to 0.013%.
        On testnet these ran on a separate vault holding Circle USDC, from the agent's command line today (<span className="mono">npm run cctp</span>); the round trips and
        their transactions are in the README.
      </span>
    </section>
  );
}

export function Wallets(p: PageProps) {
  const s = p.snap;
  const bills = s.bills.filter((b) => b.active && Number(b.next_due) * 1000 < Date.now() + 14 * 86_400_000).sort((a, b) => Number(a.next_due - b.next_due));
  let running = s.balance;
  const plan = bills.map((b) => {
    running -= b.amount;
    return { b, after: running };
  });
  const firstShort = plan.find((r) => r.after < s.policy.cash_buffer);
  const saves = onlySaves(s);
  const above = s.balance - s.policy.cash_buffer;

  return (
    <>
      <Head title="Wallets" sub={saves ? "Savings: in the vault, or lent on Blend once you approve" : "Fisc keeps the vault above your cash buffer and lends what is spare"} />
      <section className="card stat-strip">
        <div>
          <span className="muted">Total across wallets</span>
          <Amount raw={s.balance + invested(s)} size="mid" />
          <span className="muted small">Vault and its own Blend lending</span>
        </div>
        <div>
          <span className="muted">{saves ? "In the vault" : "Above the cash buffer"}</span>
          <Amount raw={saves ? s.balance : above > 0n ? above : 0n} size="mid" />
          <span className="muted small">Buffer {amt(s.policy.cash_buffer)}</span>
        </div>
        {saves ? <>
        <div>
          <span className="muted">Lent on Blend</span>
          <Amount raw={invested(s)} size="mid" />
          <span className="muted small">Interest included</span>
        </div>
        <div>
          <span className="muted">Spare to lend</span>
          <Amount raw={s.spare} size="mid" />
          <span className="muted small">Fisc proposes, you approve</span>
        </div>
        </> : <>
        <div>
          <span className="muted">Kept for bills</span>
          <Amount raw={s.dueSoon} size="mid" />
          <span className="muted small">Due in the next 14 days, never lent</span>
        </div>
        <div>
          <span className="muted">Shortfalls ahead</span>
          <div className="mid serif num">{firstShort ? 1 : 0}</div>
          <span className={`small ${firstShort ? "brass" : "muted"}`}>{firstShort ? firstShort.b.memo : "None in the next 14 days"}</span>
        </div>
        </>}
      </section>
      <div className="wallets-grid">
        <div className="stack">
          <ConnectedWallet p={p} />
          <VaultCard p={p} selected />
          <LendingCard p={p} />
          {!saves && <CrossChainCard />}
        </div>
        <section className="card card-pad w-detail">
          <div className="card-head">
            <div>
              <h2 className="w-name">
                {saves ? "Savings vault" : "Treasury vault"} <span className="tag">Stellar</span>
              </h2>
              <a className="mono" href={contractUrl(p.vaultId)} target="_blank" rel="noreferrer">
                {p.vaultId}
              </a>
            </div>
            <span style={{ display: "flex", gap: 8, flexShrink: 0 }}>
              {p.onWithdraw && (
                <button className="btn" onClick={p.onWithdraw}>
                  Withdraw
                </button>
              )}
              <button className="btn" onClick={p.onDeposit}>
                Deposit
              </button>
            </span>
          </div>
          <Amount raw={s.balance} size="huge" />
          {!saves && <>
          <div className="sec-row">
            <h3 className="sec">Next 14 days</h3>
            <span className="muted small">Balance after</span>
          </div>
          <table className="table plain-t">
            <tbody>
              <tr>
                <td className="muted">Today</td>
                <td>Current balance</td>
                <td />
                <td className="r num">{usd(s.balance)}</td>
              </tr>
              {plan.map(({ b, after }) => (
                <tr key={b.id}>
                  <td className="muted">{dueText(b.next_due)}</td>
                  <td>
                    {b.memo} <span className="muted small">to {who(b.payee)}</span>
                  </td>
                  <td className="r num">-{usd(b.amount)}</td>
                  <td className={`r num ${after < s.policy.cash_buffer ? "bad-t" : ""}`}>{after < 0n ? `-${usd(-after)}` : usd(after)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {firstShort && (
            <div className="w-callout">
              <span>
                <b>Without a deposit, {firstShort.b.memo} breaks the cash buffer</b>
                <span className="small block">Fisc will not pay it alone; it brings it to you, or recalls savings first.</span>
              </span>
              <button className="btn primary" onClick={p.onDeposit}>
                Deposit
              </button>
            </div>
          )}
          </>}
          <div className="sec-row">
            <h3 className="sec">Rules for this wallet</h3>
            {p.canAct && (
              <button className="link-btn lg" onClick={p.onSetLimits}>
                Edit in Rules
              </button>
            )}
          </div>
          {saves ? <LendingRules p={p} /> : <div className="rl">
            <div><span>Cash buffer</span><span>{amt(s.policy.cash_buffer)}</span></div>
            <div><span>Approval needed above</span><span>{amt(s.policy.per_payment_cap)}</span></div>
            <div><span>Owner</span><span><a className="mono" href={s.owner.startsWith("C") ? contractUrl(s.owner) : accountUrl(s.owner)} target="_blank" rel="noreferrer">{who(s.owner)}</a></span></div>
          </div>}
        </section>
      </div>
    </>
  );
}
