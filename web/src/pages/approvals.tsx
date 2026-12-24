// Approvals: payments the agent brought to you, with the vault's own checks.

import { lendDeadline, onlySaves, waitingLend } from "../savings";
import { useMemo, useState } from "react";
import { Check, Shield } from "../icons";
import { useSlider } from "../site";
import { enumIndex, isFraudSignal, reasonText } from "../model";
import { type PageProps, Amount, Head, PILL, amt, billMemo, contractUrl, dateOf, proposalStatus, usd, who } from "./shared";

interface Rule {
  label: string;
  ok: boolean;
  bad?: boolean;
  result: string;
}

function checksFor(p: PageProps, id: number): Rule[] {
  const s = p.snap;
  const x = s.proposals.find((q) => q.id === id)!;
  const bill = s.bills.find((b) => b.id === x.bill_id);
  const payee = s.payees[x.payee] ?? 0;
  const left = s.balance - x.amount;
  return [
    { label: "A bill you listed, for this payee and amount", ok: !!bill && bill.payee === x.payee && bill.amount === x.amount, result: bill ? "Pass" : "No such bill" },
    { label: "Payee not blocked", ok: payee !== 2, bad: payee === 2, result: payee === 2 ? "Blocked" : "Pass" },
    { label: "Payee approved by you", ok: payee === 1, result: payee === 1 ? "Pass" : "Needs you" },
    { label: `Under the per-payment cap of ${amt(s.policy.per_payment_cap)}`, ok: x.amount <= s.policy.per_payment_cap, result: x.amount <= s.policy.per_payment_cap ? "Pass" : "Needs you" },
    { label: `Inside the 24-hour budget (${usd(s.spentToday)} of ${usd(s.policy.daily_cap)} used)`, ok: s.spentToday + x.amount <= s.policy.daily_cap, result: s.spentToday + x.amount <= s.policy.daily_cap ? "Pass" : "Needs you" },
    { label: `Leaves the ${amt(s.policy.cash_buffer)} cash buffer`, ok: left >= s.policy.cash_buffer, bad: left < 0n, result: left < 0n ? "Not enough cash" : left >= s.policy.cash_buffer ? "Pass" : "Needs you" },
    { label: "Payments running", ok: !s.paused, bad: s.paused, result: s.paused ? "Paused" : "Pass" },
  ];
}

export function Approvals(p: PageProps) {
  const s = p.snap;
  const [tab, setTab] = useState<"waiting" | "decided">("waiting");
  const pending = s.proposals.filter((x) => proposalStatus(x) === "Open");
  const inv = waitingLend(s.investment);
  const decided = s.proposals.filter((x) => proposalStatus(x) !== "Open");
  const list = [...(tab === "waiting" ? pending : decided)].sort((a, b) => b.id - a.id);
  const [segRef, segInd] = useSlider<HTMLDivElement>(tab);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const selected = list.find((x) => x.id === selectedId) ?? list[0] ?? null;
  const checks = useMemo(() => (selected ? checksFor(p, selected.id) : []), [p, selected]);
  const fraud = selected ? isFraudSignal(selected.reason) : false;
  const blocked = selected ? s.payees[selected.payee] === 2 : false;
  const after = selected ? s.balance - selected.amount : 0n;
  const council = p.council;
  const memoText = selected ? `Approve and pay the agent's proposal #${selected.id}` : "";
  const filed = selected && council?.proposals.find((c) => c.memo === memoText && enumIndex(c.status, ["Open", "Executed", "Rejected"]) === 0);

  const approve = () => {
    if (!selected) return;
    if (fraud && !confirm(`Fisc flagged this as possible fraud: ${reasonText(selected.reason)}.\n\nPay ${amt(selected.amount)} to ${selected.payee} anyway?`)) return;
    p.send(`Approve #${selected.id}`, "approve", { proposal_id: selected.id });
  };

  return (
    <>
      <Head title="Approvals" sub={pending.length + (inv ? 1 : 0) ? `${pending.length + (inv ? 1 : 0)} waiting for you` : "Nothing waiting for you"} />
      {inv ? (
        <section className="card card-pad" style={{ marginBottom: 16 }}>
          <div className="ad-top">
            <span className="pill warn">Needs your approval</span>
            <span className="muted small">Investment #{inv.id}, proposed by Fisc's agent</span>
          </div>
          {/* The name only when Fisc knows the contract; the full address always, to check before signing. */}
          <h2 className="ad-title wrap-any">
            Lend spare cash to {who(inv.target) === "Blend pool" ? "the Blend pool" : <span className="mono">{inv.target}</span>}
          </h2>
          {who(inv.target) === "Blend pool" ? <p className="mono small muted wrap-any">{inv.target}</p> : null}
          <Amount raw={inv.amount} />
          <p className="muted small">
            A RISC Zero proof, checked on chain when the agent proposed this, puts its 95% value at risk at {amt(inv.var)}, inside your limit. Only spare cash above the buffer and the next 14 days of bills can go. Nothing moves until you approve. Approve before {new Date(lendDeadline(inv) * 1000).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}; after that its prices are too old and Fisc proposes again.
          </p>
          <div className="q-act inv-act">
            {p.role !== "guardian" ? (
              <button className="btn primary" disabled={!!p.busy} onClick={() => p.send(`Approve investment #${inv.id}`, "approve_invest", { id: inv.id })}>
                Approve and lend
              </button>
            ) : null}
            <button className="btn danger" disabled={!!p.busy} onClick={() => p.send(`Reject investment #${inv.id}`, "reject_invest", { caller: p.role === "guardian" ? s.guardian : s.owner, id: inv.id })}>
              Reject
            </button>
          </div>
        </section>
      ) : null}
      {onlySaves(s) && !inv && s.proposals.length === 0 ? (
        <div className="empty">Nothing waiting. When this vault has spare cash, Fisc proposes lending it on Blend here, with a proof of its risk. Past loans are in Activity.</div>
      ) : onlySaves(s) && s.proposals.length === 0 ? null : <div className="appr">
        <section className="card appr-list">
          <div className="seg" ref={segRef}>
            {segInd}
            <button className={tab === "waiting" ? "on" : ""} onClick={() => setTab("waiting")}>
              Waiting ({pending.length})
            </button>
            <button className={tab === "decided" ? "on" : ""} onClick={() => setTab("decided")}>
              Decided
            </button>
          </div>
          {list.length === 0 ? (
            <div className="empty">{tab === "waiting" ? "Nothing waiting. Fisc proposes here when a bill is over your limits, to a payee you have not approved, or looks like fraud." : "Nothing decided yet."}</div>
          ) : (
            list.map((x) => (
              <button key={x.id} className={`q-item ${selected?.id === x.id ? "on" : ""}`} onClick={() => setSelectedId(x.id)}>
                <span className="q-row">
                  <span className={`pill ${isFraudSignal(x.reason) && proposalStatus(x) === "Open" ? "bad" : PILL[proposalStatus(x)].cls}`}>
                    {proposalStatus(x) === "Open" ? (isFraudSignal(x.reason) ? "Possible fraud" : "Payment") : PILL[proposalStatus(x)].label}
                  </span>
                  <span className="muted tiny">due {dateOf(x.due)}</span>
                </span>
                <span className="q-row">
                  <b>{billMemo(s, x.bill_id)}</b>
                  <span className="num">{amt(x.amount)}</span>
                </span>
                <span className="muted small">{reasonText(x.reason)}</span>
              </button>
            ))
          )}
        </section>

        {selected ? (
          <section className="card card-pad appr-detail">
            <div className="ad-top">
              <span className={`pill ${PILL[proposalStatus(selected)].cls}`}>{proposalStatus(selected) === "Open" ? "Needs your approval" : PILL[proposalStatus(selected)].label}</span>
              <span className="muted small">Proposal #{selected.id}, made by Fisc's agent for bill #{selected.bill_id}</span>
            </div>
            {/* The full address, never shortened here: a look-alike with the same first and last characters must be visible before signing. */}
            <h2 className="ad-title wrap-any">
              Pay <span className="mono">{selected.payee}</span>
            </h2>
            <Amount raw={selected.amount} />

            <div className="flow">
              <div className="flow-box">
                <span className="muted small">Stellar</span>
                <b>{p.name} vault</b>
                <span className="small num">
                  {usd(s.balance)} → {after < 0n ? `short ${usd(-after)}` : usd(after)}
                </span>
              </div>
              <div className="flow-arrow">
                <svg viewBox="0 0 130 12" aria-hidden="true">
                  <path d="M0 6 H124 M118 1 L126 6 L118 11" stroke="#0b5c55" strokeWidth="1.8" fill="none" />
                </svg>
                <span className="teal small">Paid by the vault</span>
                <span className="muted tiny">USDC transfer on Soroban</span>
              </div>
              <div className="flow-box">
                <span className="muted small">Stellar</span>
                <b className="wrap-any">{who(selected.payee)}</b>
                <span className="small">{s.payees[selected.payee] === 1 ? "Approved payee" : s.payees[selected.payee] === 2 ? "Blocked payee" : "Not on your payee list"}</span>
              </div>
            </div>

            <h3 className="sec">
              <Shield size={16} /> Why Fisc proposed this
            </h3>
            <ol className="why-list">
              <li className={fraud ? "bad-t" : ""}>
                {fraud ? "Possible fraud: " : ""}
                {reasonText(selected.reason)}.
              </li>
              <li className="muted">Bill: “{billMemo(s, selected.bill_id)}”, due {dateOf(selected.due)}.</li>
              <li className="muted">The agent can only pay this if you approve: it cannot change the payee or the amount.</li>
            </ol>

            <div className="sec-row">
              <h3 className="sec">
                <Check size={16} /> Policy checks
              </h3>
              <span className="muted small">enforced by the vault</span>
            </div>
            <ul className="checks">
              {checks.map((c) => (
                <li key={c.label}>
                  <span className={`ck-ic ${c.ok ? "ok" : c.bad ? "bad" : "warn"}`}>{c.ok ? <Check size={14} /> : "!"}</span>
                  <span>{c.label}</span>
                  <span className={c.ok ? "good" : c.bad ? "bad-t" : "brass"}>{c.result}</span>
                </li>
              ))}
            </ul>

            {proposalStatus(selected) === "Open" && (
              <div className="ad-foot">
                <span>
                  <span className="small block">
                    {p.role === "member" ? `Files a council proposal: vault.approve(${selected.id})` : `Signs vault.approve(${selected.id})`}
                  </span>
                  <a className="mono" href={contractUrl(p.vaultId)} target="_blank" rel="noreferrer">
                    {p.role === "member" ? `${council?.threshold ?? 2} of ${council?.members.length ?? 3} owners must agree` : `${p.vaultId.slice(0, 10)}…, owner key`}
                  </a>
                </span>
                {p.role === "owner" || p.role === "member" || p.role === "guardian" ? (
                  <span className="q-act">
                    <button className="btn" disabled={!!p.busy || blocked} onClick={() => p.send("Block payee", "block_payee", { caller: p.role === "guardian" ? s.guardian : s.owner, payee: selected.payee })}>
                      Block payee
                    </button>
                    <button className="btn danger" disabled={!!p.busy} onClick={() => p.send(`Reject #${selected.id}`, "reject", { caller: p.role === "guardian" ? s.guardian : s.owner, proposal_id: selected.id })}>
                      Reject
                    </button>
                    {p.role !== "guardian" &&
                      (filed ? (
                        <button className="btn primary" onClick={() => p.go("rules")}>
                          Vote on it in Rules
                        </button>
                      ) : (
                        <button className="btn primary" disabled={!!p.busy || s.paused || blocked} onClick={approve}>
                          {p.role === "member" ? "Propose approval" : "Approve and sign"}
                        </button>
                      ))}
                  </span>
                ) : (
                  <span className="muted small">{p.signer ? "This account has no role in this vault." : "Connect an owner's wallet to decide."}</span>
                )}
              </div>
            )}
          </section>
        ) : (
          <section className="card card-pad appr-detail">
            <div className="empty">Pick a proposal to see why Fisc made it and what the vault will check.</div>
          </section>
        )}
      </div>}
    </>
  );
}
