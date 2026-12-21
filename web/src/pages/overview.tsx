// Overview: setup checklist, the treasury and its forecast, what needs you, savings, decisions, upcoming bills, rules.

import { useMemo, useState } from "react";
import { Check, Ledger } from "../icons";
import { useSlider } from "../site";
import { checkLabel, dueText, fmt } from "../model";
import { type PageProps, Amount, Head, VaultCard, ago, amt, billMemo, describeEvent, invested, proposalStatus, usd, who } from "./shared";

export function Overview(p: PageProps) {
  const s = p.snap;
  const open = s.proposals.filter((x) => proposalStatus(x) === "Open");
  const payees = Object.values(s.payees).some((v) => v === 1);
  const funded = s.balance > 0n || invested(s) > 0n;
  const hasBills = s.bills.some((b) => b.active);
  const agentOn = Number(s.agentExpires) * 1000 > Date.now();
  const today = new Date().toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });
  const sub = `${today}, ${open.length ? `${open.length} ${open.length === 1 ? "item needs" : "items need"} you` : "nothing needs you"}`;

  return (
    <>
      <Head title="Overview" sub={sub}>
        <button className="btn" onClick={p.onDeposit}>
          Deposit
        </button>
        {p.canAct && (
          <button className="btn primary" onClick={p.onAddBill}>
            Add bill
          </button>
        )}
      </Head>

      {!(payees && funded && hasBills && agentOn) && (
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
            <Step done={funded} title="Deposit USDC" note={`Send USDC on Stellar testnet to ${p.vaultId.slice(0, 10)}…`}>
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
          <span className="muted">Total treasury</span>
          <Amount raw={s.balance + invested(s)} />
          <div className="legend-row">
            <span className="muted small">
              {usd(s.balance)} in the vault{invested(s) > 0n ? ` · ${usd(invested(s))} lent on Blend` : ""}
            </span>
            <span className="legend">
              <i className="lg-line" />
              Forecast with listed bills
            </span>
          </div>
          <Forecast p={p} />
        </section>
        <section className="needs">
          <div className="needs-top">
            Needs you<span>{open.length} open</span>
          </div>
          {open.length === 0 ? (
            <p className="needs-empty">Nothing waiting. When Fisc proposes a payment it may not make alone, it lands here.</p>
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
          {open.length > 0 && (
            <button className="btn primary block" onClick={() => p.go("approvals")}>
              Review {open.length} {open.length === 1 ? "item" : "items"}
            </button>
          )}
        </section>
      </div>

      <div className="wallet-row">
        <VaultCard p={p} />
        <SavingsCard p={p} />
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
          <UpcomingBills p={p} />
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

function SavingsCard({ p }: { p: PageProps }) {
  const s = p.snap;
  const lent = invested(s);
  const target = s.positions[0]?.[0];
  return (
    <section className="card card-pad add-wallet">
      <b>Yield · Blend lending pool</b>
      <span className="num">{lent > 0n ? `${amt(lent)} lent, interest included` : "Nothing lent right now"}</span>
      <span className="muted small">
        Fisc lends only spare cash: what is above your buffer and the next 14 days of bills ({amt(s.spare)} spare now). It comes back to this vault, and
        the agent recalls it when bills need it.
      </span>
      {p.canAct && lent > 0n && target && (
        <button className="btn sm" style={{ alignSelf: "flex-start" }} disabled={!!p.busy} onClick={() => p.send("Bring savings back", "recall", { caller: s.owner, target, amount: lent })}>
          Bring it all back to the vault
        </button>
      )}
    </section>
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
                ? "Listed bill, due, approved payee, inside the caps and the buffer"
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
      <div className="rl">
        <div><span>Per payment</span><span className="num">{amt(s.policy.per_payment_cap)}</span></div>
        <div><span>Per 24 hours</span><span className="num">{usd(s.spentToday)} of {amt(s.policy.daily_cap)} used</span></div>
        <div><span>Approval needed above</span><span className="num">{amt(s.policy.per_payment_cap)}</span></div>
        <div><span>Cash buffer</span><span className="num">{amt(s.policy.cash_buffer)}</span></div>
        <div><span>Approved payees</span><span>{approved ? `${approved} accounts` : "None"}</span></div>
        <div><span>Blocked accounts</span><span>{blocked ? `${blocked} accounts` : "None"}</span></div>
        <div><span>Unlisted bills</span><span>Never paid by the agent</span></div>
      </div>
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
  { key: "7D", days: 7 },
  { key: "14D", days: 14 },
  { key: "30D", days: 30 },
  { key: "90D", days: 90 },
] as const;

/** The treasury from now forward: today's money (vault and savings) minus each listed bill on its due date, repeats included. */
function Forecast({ p }: { p: PageProps }) {
  const s = p.snap;
  const [range, setRange] = useState<(typeof RANGES)[number]["key"]>("30D");
  const [hover, setHover] = useState<number | null>(null);
  const [tabsRef, tabsInd] = useSlider<HTMLDivElement>(range);
  const days = RANGES.find((r) => r.key === range)!.days;
  const now = useMemo(() => Date.now(), [s]);
  const pts = useMemo(() => {
    const start = s.balance + invested(s);
    const dues: { t: number; amount: bigint }[] = [];
    for (const b of s.bills.filter((x) => x.active)) {
      let due = Number(b.next_due) * 1000;
      for (let i = 0; i < 60 && due <= now + days * 86_400_000; i++) {
        dues.push({ t: Math.max(due, now), amount: b.amount });
        if (b.period === 0n) break;
        due += Number(b.period) * 1000;
      }
    }
    const N = 60;
    return Array.from({ length: N + 1 }, (_, i) => {
      const t = now + (i / N) * days * 86_400_000;
      return { t, v: start - dues.filter((d) => d.t <= t).reduce((a, d) => a + d.amount, 0n) };
    });
  }, [s, days, now]);
  const first = pts[0].v;
  const last = pts[pts.length - 1].v;
  const change = last - first;
  const color = change === 0n ? "#0b5c55" : change > 0n ? "#1f8a5b" : "#c2563a";
  const max = pts.reduce((m, q) => (q.v > m ? q.v : m), pts[0].v);
  const min = pts.reduce((m, q) => (q.v < m ? q.v : m), max);
  const W = 860, H = 200, padT = 16, padB = 12;
  const lo = max === min ? (min > 0n ? min - min / 10n : 0n) : min;
  const hi = max === min ? max + (max / 10n || 1n) : max;
  const xy = pts.map((q, i) => ({ x: (i / (pts.length - 1)) * W, y: padT + (H - padT - padB) * (1 - Number(((q.v - lo) * 10_000n) / (hi - lo || 1n)) / 10_000) }));
  const line = smoothPath(xy);
  const area = `${line} L${W} ${H} L0 ${H} Z`;
  const h = hover !== null ? Math.max(0, Math.min(pts.length - 1, hover)) : null;
  const bufferY = s.policy.cash_buffer >= lo && s.policy.cash_buffer <= hi ? padT + (H - padT - padB) * (1 - Number(((s.policy.cash_buffer - lo) * 10_000n) / (hi - lo || 1n)) / 10_000) : null;
  const fmtWhen = (t: number) => new Date(t).toLocaleString("en-GB", { day: "numeric", month: "short" });
  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    setHover(Math.round(((e.clientX - r.left) / r.width) * (pts.length - 1)));
  };
  const short = last < s.policy.cash_buffer;
  return (
    <div className="pchart">
      <div className="pchart-head">
        <span className={`pchart-change ${change === 0n ? "flat" : change > 0n ? "up" : "down"}`}>
          {change === 0n ? "No bills due" : `−${usd(-change)} USDC in bills`}
          <span className="muted"> · next {range}</span>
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
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" onPointerMove={onMove} onPointerLeave={() => setHover(null)} aria-label="Treasury forecast">
          <defs>
            <linearGradient id="pchart-fill" x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" stopColor={color} stopOpacity="0.28" />
              <stop offset="100%" stopColor={color} stopOpacity="0" />
            </linearGradient>
          </defs>
          {bufferY !== null && <line x1="0" x2={W} y1={bufferY} y2={bufferY} stroke="#b07d24" strokeDasharray="5 4" vectorEffect="non-scaling-stroke" />}
          <path key={`a${range}`} className="pchart-area" d={area} fill="url(#pchart-fill)" />
          <path key={`l${range}`} className="pchart-line" d={line} stroke={color} strokeWidth="2.25" fill="none" vectorEffect="non-scaling-stroke" />
          {h !== null && (
            <g>
              <line x1={xy[h].x} x2={xy[h].x} y1="0" y2={H} stroke="#9fb0b4" strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />
              <circle cx={xy[h].x} cy={xy[h].y} r="4" fill="#fff" stroke={color} strokeWidth="2" vectorEffect="non-scaling-stroke" />
            </g>
          )}
        </svg>
        {h !== null && (
          <div className="pchart-tip" style={{ left: `${(xy[h].x / W) * 100}%` }}>
            <b className="num">{fmt(pts[h].v)} USDC</b>
            <span>{fmtWhen(pts[h].t)}</span>
          </div>
        )}
      </div>
      <div className="pchart-foot muted tiny">
        <span>Today</span>
        <span>
          {short ? `Falls below the ${usd(s.policy.cash_buffer)} buffer: deposit before then` : `Stays above the ${usd(s.policy.cash_buffer)} cash buffer (dashed)`}
        </span>
        <span>{fmtWhen(pts[pts.length - 1].t)}</span>
      </div>
    </div>
  );
}

