// Payees and Rules. The vault's settings live here: limits, payees,
// the agent's key (pause, renew, switch off) and the owners' council.

import { onlySaves } from "../savings";
import { LendingRules } from "./lending";
import { Buffer } from "buffer";
import { useEffect, useState } from "react";
import { Address, xdr } from "@stellar/stellar-sdk";
import deployment from "../../../deployments/testnet.json";
import { alertLinkOf } from "../chain";
import { clearPending, hex, loadPending, newLinkCode, savePending, sha256, telegramUrl } from "../telegramLink";
import { buildAction, KINDS, type Kind } from "../councilActions";
import { Ledger, Pause, Play } from "../icons";
import { enumIndex, short, toUnits } from "../model";
import { type PageProps, Head, amt, billMemo, contractUrl, proposalStatus, usd, who } from "./shared";

const PAYEE = ["Not approved", "Approved", "Blocked"];

export function Payees(p: PageProps) {
  const s = p.snap;
  const rows = Object.entries(s.payees).sort((a, b) => a[1] - b[1] || who(a[0]).localeCompare(who(b[0])));
  return (
    <>
      <Head title="Payees" sub="Who Fisc may pay. A listed bill to an approved payee is paid without asking you.">
        {p.canAct && (
          <button className="btn primary" onClick={p.onAddPayee}>
            Add payee
          </button>
        )}
      </Head>
      <section className="card card-pad">
        <p className="sub">Approving a payee lets the agent pay their listed bills alone, inside your caps, once you have approved the first payment. A blocked payee is never paid, even if you approve the bill.</p>
        {rows.length === 0 ? (
          <div className="empty">No payees yet. Approve your suppliers and your payroll account, and Fisc can pay their bills without asking you.</div>
        ) : (
          <ul className="bills">
            {rows.map(([a, st]) => {
              const bills = s.bills.filter((b) => b.payee === a && b.active);
              return (
                <li key={a}>
                  <b>{who(a)}</b>
                  <span className="bill-side">
                    <span className={`pill ${st === 1 ? "ok" : st === 2 ? "bad" : "warn"}`}>{st === 1 ? "Approved by you" : PAYEE[st]}</span>
                  </span>
                  <span className="bill-meta">
                    <span className="mono">{a}</span>
                    {bills.length ? ` · ${bills.map((b) => b.memo).join(", ")}` : " · no listed bills"}
                  </span>
                  <span className="bill-side">
                    {p.canAct && st !== 1 && (
                      <button
                        className="link-btn"
                        disabled={!!p.busy}
                        onClick={() => {
                          if (st === 0 && !confirm(`Approve ${a}?\n\nFisc will ask you before the first payment to this account, then can pay its listed bills alone, inside your limits. Only approve accounts you have checked.`)) return;
                          p.send(st === 2 ? "Unblock payee" : "Approve payee", "set_payee", { payee: a, status: st === 2 ? 0 : 1 });
                        }}
                      >
                        {st === 2 ? "Unblock" : "Approve"}
                      </button>
                    )}
                    {(p.canAct || p.role === "guardian") && st !== 2 && (
                      <button className="link-btn" disabled={!!p.busy} onClick={() => p.send("Block payee", "block_payee", { caller: p.role === "guardian" ? s.guardian : s.owner, payee: a })}>
                        Block
                      </button>
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </>
  );
}

export function Rules(p: PageProps) {
  const s = p.snap;
  const box = (raw: bigint) => (
    <>
      {usd(raw).replace(/\.00$/, "")} <small>USDC</small>
    </>
  );
  const approved = Object.entries(s.payees).filter(([, v]) => v === 1);
  const blocked = Object.values(s.payees).filter((v) => v === 2).length;
  const expires = Number(s.agentExpires) * 1000;
  const days = Math.floor((expires - Date.now()) / 86_400_000);
  const saves = onlySaves(s);
  const [renewDays, setRenewDays] = useState("90");

  return (
    <>
      <Head title="Rules" sub={p.council ? "Enforced by the Fisc vault contract. Only your owners' council can change them." : "Enforced by the Fisc vault contract. Only your key can change them."}>
        <a className="btn" href={contractUrl(p.vaultId)} target="_blank" rel="noreferrer">
          View contract
        </a>
      </Head>
      {saves ? <section className="card card-pad">
        <div className="card-head">
          <div>
            <h2>Lending rules</h2>
            <p className="sub">Every loan Fisc proposes</p>
          </div>
          {p.canAct && (
            <button className="btn" onClick={p.onSetLimits}>
              Edit cash kept
            </button>
          )}
        </div>
        <LendingRules p={p} />
      </section> : <div className="rules-grid">
        <section className="card card-pad">
          <div className="card-head">
            <div>
              <h2>Spending limits</h2>
              <p className="sub">Every agent payment</p>
            </div>
            {p.canAct && (
              <button className="btn" onClick={p.onSetLimits}>
                Edit limits
              </button>
            )}
          </div>
          <div className="limit-rows">
            <div><span><b>Per payment</b><small>Max single payment without you</small></span><span className="vbox num">{box(s.policy.per_payment_cap)}</span></div>
            <div><span><b>Per 24 hours</b><small>Max the agent pays alone in any 24 hours</small></span><span className="vbox num">{box(s.policy.daily_cap)}</span></div>
            <div><span><b>Cash buffer</b><small>No agent payment leaves less than this</small></span><span className="vbox num">{box(s.policy.cash_buffer)}</span></div>
            <div><span><b>Spent in 24 hours</b><small>Counts against the 24-hour budget</small></span><span className="vbox num">{box(s.spentToday)}</span></div>
          </div>
        </section>
        <section className="card card-pad">
          <div className="card-head">
            <div>
              <h2>Payees</h2>
              <p className="sub">Their listed bills are paid without asking</p>
            </div>
            {p.canAct && (
              <button className="btn" onClick={p.onAddPayee}>
                Add payee
              </button>
            )}
          </div>
          <ul className="payees">
            {approved.length === 0 && <li className="muted small">No payees yet. Fisc proposes every payment until you approve some.</li>}
            {approved.map(([a]) => (
              <li key={a}>
                <span>
                  <b>{who(a)}</b>
                  <span className="mono block">{short(a)} on Stellar</span>
                </span>
                <span className="payee-right">
                  <span className="small">cap {usd(s.policy.per_payment_cap).replace(/\.00$/, "")}</span>
                  <span className="pill ok">Allowed</span>
                </span>
              </li>
            ))}
            <li>
              <span>
                <b>
                  {blocked} blocked {blocked === 1 ? "account" : "accounts"}
                </b>
                <span className="muted small block">Never paid, even if you approve</span>
              </span>
              <span className="pill bad">Blocked</span>
            </li>
          </ul>
        </section>
      </div>}

      <section className="agent-card gap-top">
        <div>
          <h2>What the agent can and cannot do</h2>
          <p>
            {saves
              ? "Here it can propose lending spare savings on Blend and bring them back to this vault. It cannot lend without your approval, change these rules or withdraw."
              : "Its key can only call pay, propose, invest and recall. It names a bill number, never a payee or an amount, and spare cash can only go to Blend and back. It cannot list bills, approve payees, change rules or withdraw."}
          </p>
          <span className="mono light">
            {short(s.agent)}, {days >= 0 ? `key valid ${days} more days (until ${new Date(expires).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })})` : "key expired"}
            {s.guardian ? ` · guardian ${who(s.guardian)}` : ""}
          </span>
        </div>
        {p.canAct && (
          <div className="agent-actions">
            <button className="btn danger-outline" onClick={p.onPauseToggle} disabled={!!p.busy}>
              {s.paused ? <Play size={14} /> : <Pause size={14} />}
              {saves ? (s.paused ? "Resume savings" : "Pause savings") : s.paused ? "Resume payments" : "Pause all payments"}
            </button>
            <span className="renew">
              <input value={renewDays} onChange={(e) => setRenewDays(e.target.value)} inputMode="numeric" aria-label="Days" />
              <button
                className="btn dark"
                disabled={!!p.busy}
                onClick={() => {
                  const d = Number(renewDays);
                  if (!(d > 0 && d <= 365)) return alert("Days must be between 1 and 365");
                  p.send("Renew agent key", "set_agent", { agent: s.agent, expires: BigInt(Math.floor(Date.now() / 1000) + d * 86400) });
                }}
              >
                Renew for {renewDays || "?"} days
              </button>
            </span>
            {days >= 0 && (
              <button
                className="btn dark"
                disabled={!!p.busy}
                onClick={() => confirm("Switch the agent off now? It can do nothing until you renew its key.") && p.send("Switch agent off", "set_agent", { agent: s.agent, expires: BigInt(Math.floor(Date.now() / 1000)) })}
              >
                Switch agent off
              </button>
            )}
          </div>
        )}
      </section>

      <TelegramCard key={p.vaultId} p={p} />

      {p.council && <CouncilCard p={p} />}
    </>
  );
}

const LINK = (deployment as { alert_link?: string }).alert_link;
const BOT = (deployment as { telegram_bot?: string }).telegram_bot;
const BOT_KEY = (deployment as { guardian?: string }).guardian;

/** Connect Telegram: the owner signs the hash of a one-time code on chain, then opens the bot with the code. */
function TelegramCard({ p }: { p: PageProps }) {
  const [linked, setLinked] = useState<{ hash: string; at: number } | null | undefined>(undefined);
  const [pending, setPending] = useState(() => loadPending(p.vaultId));
  const [pendingHash, setPendingHash] = useState<string>();
  const [err, setErr] = useState("");

  useEffect(() => {
    if (!LINK) return;
    alertLinkOf(LINK, p.vaultId)
      .then((l) => setLinked(l ? { hash: hex(l.code_hash), at: Number(l.at) * 1000 } : null))
      .catch(() => setLinked(null));
  }, [p.vaultId, p.busy]);
  useEffect(() => {
    if (pending) sha256(pending).then((h) => setPendingHash(hex(h)));
  }, [pending]);

  if (!LINK || !BOT) return null;
  const signing = p.busy === "Link Telegram";
  const ready = !!pending && !!linked && linked.hash === pendingHash; // signed on chain: the link can be opened

  const connect = async () => {
    setErr("");
    let ok = false;
    try {
      const code = newLinkCode();
      const h = Buffer.from(await sha256(code));
      savePending(p.vaultId, code);
      setPending(code);
      ok =
        p.role === "member" && p.council
          ? await p.call("Link Telegram", p.council.id, "__propose", {
              action: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Call"), new Address(LINK).toScVal(), xdr.ScVal.scvSymbol("link"), xdr.ScVal.scvVec([new Address(p.vaultId).toScVal(), xdr.ScVal.scvBytes(h)])]),
              memo: "Link the owners' Telegram chat for alerts and the guardian",
            })
          : await p.call("Link Telegram", LINK, "link", { vault: p.vaultId, code_hash: h });
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
    if (!ok) {
      clearPending(p.vaultId);
      setPending(null);
    }
  };

  return (
    <section className="card card-pad gap-top">
      <div className="card-head">
        <div>
          <h2>Telegram alerts</h2>
          <p className="sub">
            {onlySaves(p.snap) ? "Lending proposals reach your chat, and the guardian answers /balance and /pause. " : "Held payments reach your chat, and the guardian answers /balance, /pending, /bills, /pause, /block. "}One chat can follow up to 10
            companies: link each from its own Rules. Linking is signed on chain, so only a chat you open from here is accepted.
          </p>
        </div>
        <span className={`pill ${linked ? "ok" : "muted"}`}>{linked === undefined ? "…" : linked ? "Linked" : "Not linked"}</span>
      </div>
      {linked && <p className="muted small">Link signed {new Date(linked.at).toLocaleString("en-GB")}. A new link replaces it and disconnects the old chat.</p>}
      {p.canAct ? (
        <div className="tg-row">
          {ready && (
            <a className="btn primary" href={telegramUrl(BOT, pending)} target="_blank" rel="noreferrer" onClick={() => clearPending(p.vaultId)}>
              Open Telegram and press Start
            </a>
          )}
          <button className={`btn ${ready || linked ? "" : "primary"}`} disabled={!!p.busy} onClick={connect}>
            {signing ? "Approve it in your wallet…" : linked ? "Link a new chat" : "Connect Telegram"}
          </button>
          {linked && !p.snap.guardian && BOT_KEY && (
            <button className="btn" disabled={!!p.busy} onClick={() => p.send("Let the bot stop payments", "set_guardian", { guardian: BOT_KEY })}>
              Let the bot stop payments
            </button>
          )}
        </div>
      ) : (
        <p className="muted small">Only the vault's owners can link a chat.</p>
      )}
      {err && <p className="err small">{err}</p>}
      {ready && <p className="muted small">Signed. Open @{BOT} from here and press Start: it answers at once.</p>}
      {pending && !ready && !signing && p.council && <p className="muted small">Waiting for the council to approve the link.</p>}
      {linked && !p.snap.guardian && p.canAct && (
        <p className="muted small">Alerts need nothing more. To let the bot pause, block a payee or reject a payment for you, allow it with one more signature. It can never send money or loosen a rule.</p>
      )}
    </section>
  );
}

/** The owners' council: members, threshold, open proposals with votes, and a form to file one. */
function CouncilCard({ p }: { p: PageProps }) {
  const c = p.council!;
  const now = Date.now() / 1000;
  const me = p.signer?.address;
  const isMember = !!me && c.members.includes(me);
  const list = c.proposals.slice(0, 8);
  return (
    <section className="card card-pad gap-top">
      <div className="card-head">
        <div>
          <h2>
            <Ledger className="brass" /> Owners' council
          </h2>
          <p className="sub">
            <span className="mono">{short(c.id)}</span> owns this vault. A change runs once {c.threshold} of {c.members.length} members approve it.
          </p>
        </div>
        <a className="btn" href={contractUrl(c.id)} target="_blank" rel="noreferrer">
          View council
        </a>
      </div>
      <div className="ms-members">
        {c.members.map((m) => (
          <span key={m} className={`pill ${m === me ? "ok" : "muted"}`} title={m}>
            {who(m)}
            {m === me ? " (you)" : ""}
          </span>
        ))}
      </div>
      {list.length === 0 ? (
        <p className="muted small">No proposals yet.</p>
      ) : (
        list.map((x) => {
          const status = ["Open", "Executed", "Rejected"][enumIndex(x.status, ["Open", "Executed", "Rejected"])] ?? "Open";
          const live = status === "Open" && Number(x.expires) > now;
          const votes = x.approvals.filter((a) => c.members.includes(a)).length;
          const voted = me && (x.approvals.includes(me) || x.objections.includes(me));
          return (
            <div className="ms-prop" key={x.id}>
              <span>
                <b>
                  #{x.id} {x.memo}
                </b>
                <span className="muted small block">
                  Filed by {who(x.proposer)} · {votes} of {c.threshold} approved
                  {x.objections.length ? ` · against: ${x.objections.map(who).join(", ")}` : ""}
                </span>
              </span>
              {live ? (
                <span className="agent-actions">
                  {isMember && !voted && (
                    <>
                      <button className="btn sm" disabled={!!p.busy} onClick={() => p.call(`Object to #${x.id}`, c.id, "object", { member: me, id: x.id })}>
                        Object
                      </button>
                      <button className="btn primary sm" disabled={!!p.busy} onClick={() => p.call(`Approve #${x.id}`, c.id, "approve", { member: me, id: x.id })}>
                        Approve
                      </button>
                    </>
                  )}
                  {isMember && votes >= c.threshold && (
                    <button className="btn primary sm" disabled={!!p.busy} onClick={() => p.call(`Execute #${x.id}`, c.id, "execute", { id: x.id })}>
                      Execute
                    </button>
                  )}
                  {!isMember && <span className="pill muted">Members vote</span>}
                  {isMember && voted && votes < c.threshold && <span className="pill muted">You voted</span>}
                </span>
              ) : (
                <span className={`pill ${status === "Executed" ? "ok" : status === "Rejected" ? "bad" : "muted"}`}>{status === "Open" ? "Expired" : status}</span>
              )}
            </div>
          );
        })
      )}
      {isMember ? <ProposeForm p={p} /> : <p className="muted tiny">Council members sign in to propose and vote. Every proposal and vote is a Stellar transaction.</p>}
    </section>
  );
}

function ProposeForm({ p }: { p: PageProps }) {
  const s = p.snap;
  const [kind, setKind] = useState<Kind>("withdraw");
  const [proposal, setProposal] = useState("");
  const [address, setAddress] = useState("");
  const [amount, setAmount] = useState("");
  const [days, setDays] = useState("90");
  const [err, setErr] = useState<string | null>(null);
  const fields = KINDS.find((k) => k.kind === kind)!.fields;
  const open = s.proposals.filter((x) => proposalStatus(x) === "Open");
  return (
    <details className="create-team">
      <summary>Propose an action to the council</summary>
      <form
        className="propose-form"
        onSubmit={(e) => {
          e.preventDefault();
          setErr(null);
          try {
            const { action, memo } = buildAction(
              kind,
              { proposal: proposal ? Number(proposal) : undefined, address: address.trim() || undefined, amount: amount ? toUnits(amount) : undefined, days: days ? Number(days) : undefined },
              p.vaultId,
              s.agent,
            );
            void p.call("Propose", p.council!.id, "__propose", { action, memo });
          } catch (x) {
            setErr(x instanceof Error ? x.message : String(x));
          }
        }}
      >
        <label className="field">
          <span className="label">Action</span>
          <select value={kind} onChange={(e) => setKind(e.target.value as Kind)}>
            {KINDS.map((k) => (
              <option key={k.kind} value={k.kind}>
                {k.label}
              </option>
            ))}
          </select>
        </label>
        {fields.includes("proposal") && (
          <label className="field">
            <span className="label">Bill</span>
            <select value={proposal} onChange={(e) => setProposal(e.target.value)} required>
              <option value="">{open.length ? "Choose a proposal" : "No bill is waiting"}</option>
              {open.map((x) => (
                <option key={x.id} value={x.id}>
                  #{x.id}: {billMemo(s, x.bill_id)}, {amt(x.amount)}
                </option>
              ))}
            </select>
          </label>
        )}
        {fields.includes("address") && (
          <label className="field">
            <span className="label">Account</span>
            <input className="mono-input" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="G…" required />
          </label>
        )}
        {fields.includes("amount") && (
          <label className="field">
            <span className="label">Amount (USDC)</span>
            <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" placeholder="0.00" required />
          </label>
        )}
        {fields.includes("days") && (
          <label className="field">
            <span className="label">Days</span>
            <input value={days} onChange={(e) => setDays(e.target.value)} inputMode="numeric" required />
          </label>
        )}
        {err && <p className="error">{err}</p>}
        <button className="btn primary" type="submit" disabled={!!p.busy}>
          Propose
        </button>
      </form>
    </details>
  );
}
