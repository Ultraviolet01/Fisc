// Overview: setup checklist, the treasury and its balance chart, what needs you, savings, decisions, upcoming bills, rules.

import { useEffect, useMemo, useState } from "react";
import { cashFlows } from "../chain";
import { lendingSteps, onlySaves, waitingLend } from "../savings";
import { LendingCard, LendingRules, TurnOnLending } from "./lending";
import { Check, Ledger } from "../icons";
import { useSlider } from "../site";
import { ExportButton } from "./export";
import { balanceSamples, checkLabel, dueText, fmt, paidByAgent } from "../model";
import { type PageProps, Amount, Head, VaultCard, ago, amt, billMemo, describeEvent, invested, proposalStatus, tokenName, usd, who } from "./shared";

export function Overview(p: PageProps) {
  const s = p.snap;
  const open = s.proposals.filter((x) => proposalStatus(x) === "Open");
  const saves = onlySaves(s);
  const lend = waitingLend(s.investment);
  const waiting = open.length + (lend ? 1 : 0);
  const payees = Object.values(s.payees).some((v) => v === 1);
  const funded = s.balance > 0n || invested(s) > 0n;
  const hasBills = s.bills.some((b) => b.active);
  const agentOn = Number(s.agentExpires) * 1000 > Date.now();
  const today = new Date().toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });
  const sub = `${today}, ${waiting ? `${waiting} ${waiting === 1 ? "item needs" : "items need"} you` : "nothing needs you"}`;

  return (
    <>
      <Head title="Overview" sub={sub}>
        <button className={saves ? "btn primary" : "btn"} onClick={p.onDeposit}>
          Deposit
        </button>
        {p.onWithdraw && (
          <button className="btn" onClick={p.onWithdraw}>
            Withdraw
          </button>
        )}
        <ExportButton vaultId={p.vaultId} company={p.name} snap={s} events={p.events} />
        {p.canAct && !saves && (
          <button className="btn primary" onClick={p.onAddBill}>
            Add bill
          </button>
        )}
      </Head>

      {s.lending && !(funded && agentOn && !lendingSteps(s.lending).length) && (
        <section className="setup">
          <div>
            <h2 className="serif">Finish setting up {p.name}</h2>
            <p className="why">A savings company holds Blend's test USDC. Fisc proposes lending what is spare, and you approve each time.</p>
          </div>
          <div className="checklist">
            <Step done title="Vault created" note={`${p.vaultId.slice(0, 10)}… · holds Blend USDC`} mono />
            <Step done={agentOn} title={agentOn ? "Fisc's agent connected" : "Fisc's agent key expired"} note={agentOn ? "Can propose lending and bring it back" : "Renew it from Rules"} />
            <Step done={funded} title="Deposit Blend USDC" note="From your wallet, as with any company">
              <button className="btn sm" onClick={p.onDeposit}>Deposit</button>
            </Step>
            <Step done={!lendingSteps(s.lending).length} title="Turn on lending" note="A 0.5% risk limit, and Blend as the only destination">
              <TurnOnLending p={p} />
            </Step>
          </div>
        </section>
      )}
      {!s.lending && !(payees && funded && hasBills && agentOn) && (
        <section className="setup">
          <div>
            <h2 className="serif">Finish setting up {p.name}</h2>
            <p className="why">A few steps left before Fisc can pay this company's bills on its own. Until then it can still propose payments for you to approve.</p>
          </div>
          <div className="checklist">
            <Step done title="Vault created" note={`${p.vaultId.slice(0, 10)}… · limits set when it was created`} mono />
            <Step done={agentOn} title={agentOn ? "Fisc's agent connected" : "Fisc's agent key expired"} note={agentOn ? "Can call pay, propose, invest and recall only" : "Renew it from Rules"} />
            <Step done={payees} title="Approve the payees Fisc may pay" note="Suppliers, payroll and your other accounts">
              {p.canAct && <button className="btn primary sm" onClick={p.onAddPayee}>Add payees</button>}
            </Step>
            <Step done={funded} title="Deposit USDC" note="Circle USDC for bills, Blend USDC for savings, or both">
              <button className="btn sm" onClick={p.onDeposit}>Deposit</button>
            </Step>
            <Step done={hasBills} title="List the bills Fisc should pay" note="Hosting, payroll, suppliers: to whom, how much and when">
              {p.canAct && <button className="btn sm" onClick={p.onAddBill}>Add bill</button>}
            </Step>
          </div>
        </section>
      )}

      <div className="ov-top">
        <section className="card card-pad">
          <span className="muted">{p.onOpenPartner ? (s.lending ? "Savings" : "Bills") : "Total treasury"}</span>
          <Amount raw={s.balance + invested(s)} />
          <div className="legend-row">
            <span className="muted small">
              {usd(s.balance)} in the vault{invested(s) >= 100_000n ? ` · ${usd(invested(s))} lent on Blend` : ""} · {tokenName(s.token)}
            </span>
            <span className="legend">
              <i className="lg-line" />
              Balance over time
            </span>
          </div>
          <Forecast p={p} />
        </section>
        <section className="needs">
          <div className="needs-top">
            Needs you<span>{waiting} open</span>
          </div>
          {lend && (
            <div className="needs-item">
              <b>
                Lend spare cash on Blend
                <span className="num">{amt(lend.amount)}</span>
              </b>
              <span>Proven inside your risk limit. Nothing moves until you approve.</span>
            </div>
          )}
          {waiting === 0 ? (
            <p className="needs-empty">{saves ? "Nothing waiting. When Fisc proposes lending your savings, it lands here." : "Nothing waiting. When Fisc proposes a payment it may not make alone, it lands here."}</p>
          ) : (
            open.slice(0, 2).map((x) => (
              <div key={x.id} className="needs-item">
                <b>
                  {billMemo(s, x.bill_id)}
                  <span className="num">{amt(x.amount)}</span>
                </b>
                <span>
                  To {who(x.payee)}: {x.reason}
                </span>
              </div>
            ))
          )}
          {waiting > 0 && (
            <button className="btn primary block" onClick={() => p.go("approvals")}>
              Review {waiting} {waiting === 1 ? "item" : "items"}
            </button>
          )}
        </section>
      </div>

      <div className="wallet-row">
        <VaultCard p={p} />
        <LendingCard p={p} />
      </div>

      <div className="ov-bottom">
        <section className="card card-pad">
          <div className="card-head">
            <div>
              <h2>Fisc's decisions</h2>
              <p className="sub">Every move, with the rule it checked</p>
            </div>
            <button className="link-btn lg" onClick={() => p.go("activity")}>
              View all
            </button>
          </div>
          <Decisions p={p} />
        </section>
        <div className="stack">
          {!saves && <UpcomingBills p={p} />}
          <RulesCard p={p} />
        </div>
      </div>
    </>
  );
}

function Step(props: { done: boolean; title: string; note: string; mono?: boolean; children?: React.ReactNode }) {
  return (
    <div className={`ck ${props.done ? "done" : ""}`}>
      <span className="box">{props.done && <Check size={13} />}</span>
      <span className="t">
        <b>{props.title}</b>
        <span className={props.mono ? "mono" : ""}>{props.note}</span>
      </span>
      {!props.done && props.children}
    </div>
  );
}

function Decisions({ p }: { p: PageProps }) {
  const s = p.snap;
  if (p.events === null) return <div className="empty">Reading the vault's history from Stellar…</div>;
  const rows = [...p.events].filter((e) => ["paid", "proposed", "rejected", "invest", "recall", "pause", "unpause", "withdraw"].includes(e.kind)).reverse().slice(0, 5);
  if (rows.length === 0)
    return <div className="empty">No moves in the last 7 days the network keeps. Each payment Fisc makes or proposes shows here with the rule it checked.</div>;
  return (
    <ul className="decisions">
      {rows.map((e) => {
        const d = describeEvent(e, s);
        return (
          <li key={`${e.tx}${e.kind}`}>
            <div className="dec-line">
              <span className={`pill ${d.pill.cls}`}>{d.pill.label}</span>
              <b>{d.what}</b>
              {d.amount !== undefined && <span className="dec-amt num">{amt(d.amount)}</span>}
              <span className="muted small">{ago(e.at)}</span>
            </div>
            <span className="dec-reason">
              {e.kind === "paid"
                ? paidByAgent(e.topic)
                  ? "Listed bill, due, approved payee, inside the caps and the buffer"
                  : "Approved by the owners, so the caps and the buffer did not apply"
                : e.kind === "invest"
                  ? "Spare cash only: above the buffer and 14 days of bills"
                  : e.kind === "recall"
                    ? "Can only come back to the vault"
                    : e.kind === "proposed"
                      ? "Not allowed alone, so it asked you"
                      : "Signed by the owner or guardian"}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function UpcomingBills({ p }: { p: PageProps }) {
  const s = p.snap;
  const bills = s.bills.filter((b) => b.active).sort((a, b) => Number(a.next_due - b.next_due));
  return (
    <section className="card card-pad">
      <div className="card-head">
        <div>
          <h2>Upcoming payments</h2>
          <p className="sub">Bills Fisc pays inside your limits</p>
        </div>
        {p.canAct && (
          <button className="link-btn lg" onClick={p.onAddBill}>
            Add bill
          </button>
        )}
      </div>
      {bills.length === 0 ? (
        <div className="empty">No bills yet. List one, like hosting or payroll, and Fisc pays it when it is due.</div>
      ) : (
        <ul className="bills">
          {bills.map((b) => {
            const c = checkLabel(s.checks[b.id] ?? -1, b.next_due);
            const cls = c.tone === "ok" ? "ok" : c.tone === "stop" ? "bad" : c.tone === "owner" ? "warn" : "muted";
            return (
              <li key={b.id}>
                <b>{b.memo}</b>
                <span className="bill-amt">{amt(b.amount)}</span>
                <span className="bill-meta">
                  {who(b.payee)} · {dueText(b.next_due)}
                  {b.period > 0n ? ` · every ${Number(b.period) / 86400} days` : ""}
                </span>
                <span className="bill-side">
                  <span className={`pill ${cls}`}>{c.text.replace("Needs you: ", "")}</span>
                  {p.canAct && (
                    <button className="link-btn" disabled={!!p.busy} onClick={() => p.send("Remove bill", "remove_bill", { bill_id: b.id })}>
                      Remove
                    </button>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function RulesCard({ p }: { p: PageProps }) {
  const s = p.snap;
  const approved = Object.values(s.payees).filter((v) => v === 1).length;
  const blocked = Object.values(s.payees).filter((v) => v === 2).length;
  return (
    <section className="card card-pad">
      <div className="rules-head">
        <h2>
          <Ledger className="brass" />
          Active rules
        </h2>
        <span className="muted small">Enforced on chain</span>
      </div>
      {onlySaves(s) ? <LendingRules p={p} /> : <div className="rl">
        <div><span>Per payment</span><span className="num">{amt(s.policy.per_payment_cap)}</span></div>
        <div><span>Per 24 hours</span><span className="num">{usd(s.spentToday)} of {amt(s.policy.daily_cap)} used</span></div>
        <div><span>Approval needed above</span><span className="num">{amt(s.policy.per_payment_cap)}</span></div>
        <div><span>Cash buffer</span><span className="num">{amt(s.policy.cash_buffer)}</span></div>
        <div><span>Approved payees</span><span>{approved ? `${approved} accounts` : "None"}</span></div>
        <div><span>Blocked accounts</span><span>{blocked ? `${blocked} accounts` : "None"}</span></div>
        <div><span>Unlisted bills</span><span>Never paid by the agent</span></div>
      </div>}
    </section>
  );
}

/** Smooth path through points, without overshooting between them (monotone cubic). */
function smoothPath(pts: { x: number; y: number }[]): string {
  if (pts.length < 2) return "";
  const n = pts.length;
  const dx = pts.slice(1).map((q, i) => q.x - pts[i].x);
  const m = pts.slice(1).map((q, i) => (q.y - pts[i].y) / (dx[i] || 1));
  const t = pts.map((_, i) => (i === 0 ? m[0] : i === n - 1 ? m[n - 2] : m[i - 1] * m[i] <= 0 ? 0 : (m[i - 1] + m[i]) / 2));
  let d = `M${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  for (let i = 0; i < n - 1; i++) {
    const h = dx[i] / 3;
    d += ` C${(pts[i].x + h).toFixed(1)} ${(pts[i].y + t[i] * h).toFixed(1)} ${(pts[i + 1].x - h).toFixed(1)} ${(pts[i + 1].y - t[i + 1] * h).toFixed(1)} ${pts[i + 1].x.toFixed(1)} ${pts[i + 1].y.toFixed(1)}`;
  }
  return d;
}

const RANGES = [
  { key: "24H", ms: 86_400_000 },
  { key: "3D", ms: 3 * 86_400_000 },
  { key: "7D", ms: 7 * 86_400_000 },
] as const;

/**
 * The treasury's real balance (vault plus savings) over the chosen range, ending now:
 * deposits raise the line, payments and withdrawals lower it. Lending to savings and
 * bringing it back are left out, since the money is still the company's.
 * The footer says what the bills of the next 14 days will take.
 */
function Forecast({ p }: { p: PageProps }) {
  const s = p.snap;
  const [range, setRange] = useState<(typeof RANGES)[number]["key"]>("7D");
  const [hover, setHover] = useState<number | null>(null);
  const [moves, setMoves] = useState<Awaited<ReturnType<typeof cashFlows>> | null>(null);
  const [failed, setFailed] = useState(false);
  const [tabsRef, tabsInd] = useSlider<HTMLDivElement>(range);
  const ms = RANGES.find((r) => r.key === range)!.ms;
  // Money lent and brought back is still the company's: leave it out, once the vault's own events say which moves those are.
  const savingsTx = useMemo(() => p.events && new Set(p.events.filter((e) => e.kind === "invest" || e.kind === "recall").map((e) => e.tx)), [p.events]);
  const flows = useMemo(() => (moves && savingsTx ? moves.filter((x) => !savingsTx.has(x.tx)) : null), [moves, savingsTx]);
  const now = useMemo(() => Date.now(), [s, flows]);
  useEffect(() => {
    let live = true;
    cashFlows(s.token, p.vaultId)
      .then((f) => {
        if (!live) return;
        setMoves(f);
        setFailed(false);
      })
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [p.vaultId, s.token, s.balance]);
  const total = s.balance + invested(s);
  const pts = useMemo(() => balanceSamples(total, flows ?? [], ms, now, 60), [total, flows, ms, now]);
  const first = pts[0].v;
  const last = pts[pts.length - 1].v;
  const change = last - first;
  const color = change === 0n ? "#0b5c55" : change > 0n ? "#1f8a5b" : "#c2563a";
  const max = pts.reduce((m, q) => (q.v > m ? q.v : m), pts[0].v);
  const min = pts.reduce((m, q) => (q.v < m ? q.v : m), max);
  const W = 860, H = 200, padT = 16, padB = 12;
  const lo = max === min ? (min > 0n ? min - min / 10n : 0n) : min;
  const hi = max === min ? max + (max / 10n || 1n) : max;
  const t0 = pts[0].t, t1 = pts[pts.length - 1].t;
  const yOf = (v: bigint) => padT + (H - padT - padB) * (1 - Number(((v - lo) * 10_000n) / (hi - lo || 1n)) / 10_000);
  const xy = pts.map((q) => ({ x: ((q.t - t0) / (t1 - t0 || 1)) * W, y: yOf(q.v) }));
  const line = smoothPath(xy);
  const area = `${line} L${W} ${H} L0 ${H} Z`;
  const h = hover;
  const buf = s.policy.cash_buffer;
  const bufferY = buf >= lo && buf <= hi ? yOf(buf) : null;
  const fmtWhen = (t: number) => new Date(t).toLocaleString("en-GB", range === "24H" ? { hour: "2-digit", minute: "2-digit" } : { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * W;
    let best = 0;
    xy.forEach((q, i) => {
      if (Math.abs(q.x - x) < Math.abs(xy[best].x - x)) best = i;
    });
    setHover(best);
  };
  // What the listed bills take in the next 14 days, repeats included.
  const horizon = now + 14 * 86_400_000;
  let owed = 0n, count = 0;
  for (const b of s.bills.filter((x) => x.active)) {
    let due = Number(b.next_due) * 1000;
    for (let i = 0; i < 60 && due <= horizon; i++) {
      owed += b.amount;
      count++;
      if (b.period === 0n) break;
      due += Number(b.period) * 1000;
    }
  }
  const after = total - owed;
  return (
    <div className="pchart">
      <div className="pchart-head">
        <span className={`pchart-change ${change === 0n ? "flat" : change > 0n ? "up" : "down"}`}>
          {flows === null ? (failed ? "Could not read the transfers; today's balance only" : "Reading transfers…") : change === 0n ? "No change" : `${change > 0n ? "+" : "−"}${usd(change > 0n ? change : -change)} USDC`}
          <span className="muted"> · past {range}</span>
        </span>
        <div className="pchart-tabs" role="tablist" aria-label="Range" ref={tabsRef}>
          {tabsInd}
          {RANGES.map((r) => (
            <button key={r.key} role="tab" aria-selected={range === r.key} className={range === r.key ? "on" : ""} onClick={() => setRange(r.key)}>
              {r.key}
            </button>
          ))}
        </div>
      </div>
      <div className="pchart-box">
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" onPointerMove={onMove} onPointerLeave={() => setHover(null)} aria-label="Treasury balance">
          <defs>
            <linearGradient id="pchart-fill" x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" stopColor={color} stopOpacity="0.28" />
              <stop offset="100%" stopColor={color} stopOpacity="0" />
            </linearGradient>
          </defs>
          {bufferY !== null && <line x1="0" x2={W} y1={bufferY} y2={bufferY} stroke="#b07d24" strokeDasharray="5 4" vectorEffect="non-scaling-stroke" />}
          <path key={`a${range}`} className="pchart-area" d={area} fill="url(#pchart-fill)" />
          <path key={`l${range}`} className="pchart-line" d={line} stroke={color} strokeWidth="2.25" fill="none" vectorEffect="non-scaling-stroke" />
          {h !== null && xy[h] && (
            <g>
              <line x1={xy[h].x} x2={xy[h].x} y1="0" y2={H} stroke="#9fb0b4" strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />
              <circle cx={xy[h].x} cy={xy[h].y} r="4" fill="#fff" stroke={color} strokeWidth="2" vectorEffect="non-scaling-stroke" />
            </g>
          )}
        </svg>
        {h !== null && xy[h] && (
          <div className="pchart-tip" style={{ left: `${(xy[h].x / W) * 100}%` }}>
            <b className="num">{fmt(pts[h].v)} USDC</b>
            <span>{fmtWhen(pts[h].t)}</span>
          </div>
        )}
      </div>
      <div className="pchart-foot muted tiny">
        <span style={{ whiteSpace: "nowrap" }}>{new Date(t0).toLocaleString("en-GB", range === "24H" ? { hour: "2-digit", minute: "2-digit" } : { day: "numeric", month: "short" })}</span>
        <span>
          {count === 0
            ? `${onlySaves(s) ? "" : "No bills in the next 14 days · "}${usd(buf)} cash buffer (dashed)`
            : `${count} ${count === 1 ? "bill" : "bills"} in the next 14 days: ${usd(owed)} USDC${after < buf ? `, leaving ${usd(after > 0n ? after : 0n)}, below the ${usd(buf)} buffer: deposit before then` : `, leaving ${usd(after)} above the ${usd(buf)} buffer`}`}
        </span>
        <span>Now</span>
      </div>
    </div>
  );
}

