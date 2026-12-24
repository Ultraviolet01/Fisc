// Lending idle cash on Blend. Blend's testnet pool lends only its own test USDC, so a company
// that pays bills in Circle's USDC lends from a second company that holds Blend's. A savings
// company shows its own position; the demo's bills vault shows the demo's lending vault.

import { useEffect, useState } from "react";
import deployment from "../../../deployments/testnet.json";
import { snapshot, type Snapshot } from "../chain";
import { short } from "../model";
import { BLEND_USDC, lendingSteps, MIN_LEND, onlySaves, waitingLend } from "../savings";
import { type PageProps, amt, contractUrl, invested } from "./shared";

const LENDING = (deployment as { lending_vault?: string }).lending_vault;

/** The owner's signatures that let Fisc propose lending; nothing to show once both are given. */
export function TurnOnLending({ p }: { p: PageProps }) {
  const steps = p.snap.lending ? lendingSteps(p.snap.lending) : [];
  if (!steps.length || !p.canAct) return null;
  const run = async () => {
    for (const x of steps) if (!(await p.send(x.label, x.method, x.args))) return;
  };
  return (
    <button className="btn primary sm" style={{ alignSelf: "flex-start" }} disabled={!!p.busy} onClick={run}>
      {steps.some((x) => x.label === p.busy) ? "Approve it in your wallet…" : `Turn on lending (${steps.length} signature${steps.length > 1 ? "s" : ""})`}
    </button>
  );
}

/** What limits a savings vault: the rows shown where a bills vault lists its payment limits. */
export function LendingRules({ p }: { p: PageProps }) {
  const s = p.snap;
  const l = s.lending;
  return (
    <div className="rl">
      <div><span>Lending</span><span>{l && lendingSteps(l).length === 0 ? "On" : "Off until you turn it on"}</span></div>
      <div><span>Your approval</span><span>Needed every time</span></div>
      <div><span>Most value at risk</span><span className="num">{l?.limitBps ? `${l.limitBps / 100}% of each loan, proven` : "Not set"}</span></div>
      <div><span>Where it may go</span><span>{l?.allowed ? "Blend's lending pool" : "Nowhere yet"}</span></div>
      <div><span>Kept in cash</span><span className="num">{amt(s.policy.cash_buffer)}</span></div>
      <div><span>Smallest loan</span><span className="num">{amt(MIN_LEND)}</span></div>
    </div>
  );
}

export function LendingCard({ p }: { p: PageProps }) {
  const s = p.snap;
  const demo = p.vaultId === deployment.vault && s.positions.length === 0;
  const [lv, setLv] = useState<Snapshot | null | undefined>(undefined);
  useEffect(() => {
    if (!demo || !LENDING) return;
    let live = true;
    snapshot(LENDING).then((x) => live && setLv(x)).catch(() => live && setLv(null));
    return () => {
      live = false;
    };
  }, [demo]);
  const target = s.positions[0]?.[0];
  const all = invested(s);
  const lent = all >= 100_000n ? all : 0n; // interest under a cent, left after a recall, is not a loan
  if (s.token === BLEND_USDC || s.positions.length > 0) {
    const off = s.lending && lendingSteps(s.lending).length > 0;
    return (
      <section className="card card-pad add-wallet">
        <b>Lending · Blend pool</b>
        <span className="num">{lent > 0n ? `${amt(lent)} lent, interest included` : off ? "Lending is off" : "Nothing lent right now"}</span>
        <span className="muted small">
          {off
            ? "Turn it on and Fisc may propose lending this company's spare cash on Blend. Each proposal carries a proof that its risk is inside a 0.5% limit, and nothing moves until you approve it."
            : `Fisc lends only spare cash: what is above the buffer${onlySaves(s) ? "" : " and the next 14 days of bills"} (${amt(s.spare)} spare now). ${
                waitingLend(s.investment) ? "A proposal is waiting for you in Approvals." : s.spare < MIN_LEND ? `It proposes once at least ${amt(MIN_LEND)} is spare.` : "It proposes lending it in one of its next rounds, every 15 minutes, for you to approve."
              }`}
          {lent > 0n && target && (
            <>
              {" "}Lent through <a className="mono" href={contractUrl(target)} target="_blank" rel="noreferrer">{short(target)}</a>, which can only return it to this vault.
            </>
          )}
        </span>
        <TurnOnLending p={p} />
        {p.canAct && lent > 0n && target && (
          <button className="btn sm" style={{ alignSelf: "flex-start" }} disabled={!!p.busy} onClick={() => p.send("Bring savings back", "recall", { caller: s.owner, target, amount: lent })}>
            Bring it all back to the vault
          </button>
        )}
      </section>
    );
  }
  if (p.onOpenPartner) {
    const x = p.partner;
    return (
      <section className="card card-pad add-wallet">
        <b>{p.name}'s savings · Blend pool</b>
        <span className="num">{x ? `${amt(x.balance + invested(x))}, ${invested(x) > 0n ? `${amt(invested(x))} of it lent` : "none of it lent yet"}` : "Reading…"}</span>
        <span className="muted small">
          {x && waitingLend(x.investment) ? "Fisc has proposed lending and is waiting for your approval." : "Kept in its own vault in Blend's test USDC, the only token Blend's testnet pool lends."}
        </span>
        <button className="btn sm" style={{ alignSelf: "flex-start" }} onClick={p.onOpenPartner}>
          Open savings
        </button>
      </section>
    );
  }
  if (!demo || !LENDING)
    return (
      <section className="card card-pad add-wallet">
        <b>Lending · Blend pool</b>
        <span className="muted small">
          {p.name} holds Circle USDC, to pay bills. Blend's testnet pool lends only Blend's own test USDC, so savings go in a second vault that holds that. Both show here as {p.name}.
        </span>
        {p.onAddSavings && (
          <button className="btn sm" style={{ alignSelf: "flex-start" }} onClick={p.onAddSavings}>
            Add savings
          </button>
        )}
      </section>
    );
  return (
    <section className="card card-pad add-wallet">
      <b>Lending · Blend pool</b>
      <span className="num">{lv ? `${amt(invested(lv))} lent (Blend test USDC)` : lv === null ? "Could not read the lending vault" : "Reading…"}</span>
      <span className="muted small">
        Bills are paid in Circle USDC from this vault. Blend's testnet pool lends only Blend's own test USDC, so idle cash is lent from a separate vault,{" "}
        <a className="mono" href={contractUrl(LENDING)} target="_blank" rel="noreferrer">{short(LENDING)}</a>
        {lv ? `, which holds ${amt(lv.balance)} of Blend test USDC in cash and lends only what is above its buffer.` : "."}
      </span>
    </section>
  );
}
