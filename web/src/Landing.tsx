// Landing page. The scene: bills slide toward the vault's gate. A bill you
// listed, inside your limits, goes through and is paid; one you did not list
// stops at the gate and waits for you.

import { useEffect, useState } from "react";
import { APP, REPO, SiteNav, useReveal } from "./site";

/** True on phone and small tablet widths, where the scene frames the whole gate. */
function useNarrow() {
  const query = "(max-width: 900px)";
  const [narrow, setNarrow] = useState(() => typeof window !== "undefined" && window.matchMedia(query).matches);
  useEffect(() => {
    const m = window.matchMedia(query);
    const on = () => setNarrow(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return narrow;
}

/** One bill slip: a ruled card with a payee, an amount and a stamp area. */
function Slip({ x, y, payee, amount, listed }: { x: number; y: number; payee: string; amount: string; listed: boolean }) {
  return (
    <g transform={`translate(${x} ${y})`}>
      <rect className="slip-shadow" x="6" y="8" width="220" height="132" rx="6" />
      <rect className="slip-card" width="220" height="132" rx="6" />
      <rect width="220" height="8" rx="3" fill={listed ? "#0b5c55" : "#b07d24"} />
      <text x="18" y="40" className="slip-label">Bill</text>
      <text x="18" y="64" className="slip-payee">{payee}</text>
      <path d="M18 82 H202 M18 98 H150" className="slip-rule" />
      <text x="18" y="124" className="slip-amt">{amount}</text>
      <text x="202" y="124" textAnchor="end" className="slip-tag" fill={listed ? "#0b5c55" : "#b07d24"}>
        {listed ? "on your list" : "not on your list"}
      </text>
    </g>
  );
}

function Scene() {
  const narrow = useNarrow();
  return (
    <div className="scene" role="img" aria-label="Bills slide toward the vault's gate. A bill on your list, inside your limits, passes and is paid. One that is not on your list stops at the gate and waits for you.">
      <div className="scene-caption">
        <div className="cap light">
          <b className="serif">A bill you listed, inside your limits</b>
          <span>Through the gate, so Fisc pays it alone</span>
        </div>
        <div className="cap heavy">
          <b className="serif">A bill you never listed</b>
          <span>Stopped at the gate, so it waits for you</span>
        </div>
      </div>
      <svg viewBox={narrow ? "200 96 1060 544" : "0 0 1440 640"} preserveAspectRatio={narrow ? "xMidYMid meet" : "xMidYMax slice"} aria-hidden="true">
        <g className="sky">
          {[120, 330, 540, 750, 960, 1170, 1380].map((x) => (
            <line key={x} x1={x} x2={x} y1="0" y2="430" />
          ))}
          <line x1="0" x2="1440" y1="150" y2="150" />
          <line x1="0" x2="1440" y1="300" y2="300" />
        </g>
        {/* the ledger rail the bills travel on */}
        <rect className="sea" x="0" y="430" width="1440" height="210" />
        <line className="sea-edge" x1="0" x2="1440" y1="430" y2="430" strokeWidth="2" />
        <g className="rail-ticks">
          {Array.from({ length: 30 }, (_, i) => (
            <path key={i} d={`M${i * 52} 470 h26`} />
          ))}
        </g>

        {/* the vault and its gate */}
        <g className="vault">
          <rect x="1010" y="150" width="300" height="280" rx="8" className="vault-body" />
          <rect x="1034" y="174" width="252" height="232" rx="4" className="vault-door" />
          <circle cx="1160" cy="290" r="54" className="vault-dial" />
          <circle cx="1160" cy="290" r="40" className="vault-dial-in" />
          <g className="vault-spokes">
            {[0, 60, 120].map((a) => (
              <path key={a} d="M1112 290 H1208" transform={`rotate(${a} 1160 290)`} />
            ))}
          </g>
          <text x="1160" y="140" textAnchor="middle" className="vault-name">FISC VAULT</text>
        </g>
        <g className="gate">
          <rect x="930" y="250" width="14" height="180" rx="3" className="gate-post" />
          <g className="gate-arm">
            <rect x="760" y="250" width="184" height="12" rx="6" className="gate-bar" />
            <path d="M780 250 v12 M820 250 v12 M860 250 v12 M900 250 v12" className="gate-stripe" />
          </g>
          <text x="937" y="236" textAnchor="middle" className="gate-label">your rules</text>
        </g>

        {/* the listed bill passes; the unlisted one stops at the gate */}
        <g className="slip slip-ok">
          <Slip x={0} y={290} payee="Northwind Hosting" amount="1,240 USDC" listed />
          <g className="stamp" transform="translate(150 300) rotate(-8)">
            <rect width="74" height="30" rx="4" className="stamp-box ok" />
            <text x="37" y="21" textAnchor="middle" className="stamp-text ok">PAID</text>
          </g>
        </g>
        <g className="slip slip-stop">
          <Slip x={0} y={290} payee="Northwlnd Hosting" amount="12,400 USDC" listed={false} />
          <g className="stamp" transform="translate(130 300) rotate(-6)">
            <rect width="94" height="30" rx="4" className="stamp-box wait" />
            <text x="47" y="21" textAnchor="middle" className="stamp-text wait">ASK OWNER</text>
          </g>
        </g>
      </svg>
    </div>
  );
}

export default function Landing() {
  useReveal(".l-how h2, .l-how li, .l-how .l-more, .l-dark > div, .l-cta > *");
  return (
    <div className="landing">
      <SiteNav />

      <section className="l-hero">
        <h1 className="serif">
          Pays your bills.
          <br />
          Only the ones you listed
        </h1>
        <div className="l-hero-row">
          <p>
            Fisc is an AI agent that runs your company's bills on Stellar: it pays what you listed when it is due, keeps cash for what is coming,
            lends idle cash on Blend and moves USDC across chains, always inside limits a Soroban vault enforces.
          </p>
          <div className="l-actions">
            <a className="btn primary" href={APP}>
              Open app
            </a>
            <a className="btn" href={`${REPO}#try-it`}>
              Try the demo
            </a>
          </div>
        </div>
      </section>

      <Scene />

      <section className="l-how" id="how">
        <h2 className="serif">How it works</h2>
        <ol>
          <li>
            <span className="serif n">1</span>
            <h3>List your bills</h3>
            <p>Each bill names a payee, an amount and a due date, in a Soroban vault you own. Set a per-payment cap, a 24-hour budget and a cash buffer. Only you, or your council, can change them.</p>
          </li>
          <li>
            <span className="serif n">2</span>
            <h3>Fisc pays what is due</h3>
            <p>The agent pays a listed bill when it is due, to an approved payee, inside your caps. Spare cash goes to Blend to earn interest, and comes back before bills need it.</p>
          </li>
          <li>
            <span className="serif n">3</span>
            <h3>You decide the rest</h3>
            <p>A new payee, an amount over your cap, a name that imitates one you pay: the agent cannot pay these. It proposes them, with its reason, and waits for you.</p>
          </li>
        </ol>
        <a className="l-more" href={`${REPO}#how-it-works`}>
          How Fisc works in detail
        </a>
      </section>

      <section className="l-dark" id="security">
        <div>
          <h2 className="serif">
            It can't pay
            <br />
            what you didn't list
          </h2>
          <p>
            Not "won't". Can't. The agent's key names a bill number, never a payee or an amount: the vault reads those from your listing, checks your
            caps, the payee and the cash buffer, and refuses anything else before money moves. The key expires on a date you set.
          </p>
          <a className="l-more light" href={`${REPO}#security`}>
            Read the security notes
          </a>
        </div>
        <div className="keys">
          <span className="keys-label">What the agent's key can call on your Fisc vault</span>
          <ul>
            <li>
              <span className="mono">pay(bill_id)</span>
              <span className="allowed">Listed bills only</span>
            </li>
            <li>
              <span className="mono">propose(bill_id)</span>
              <span className="allowed">Allowed</span>
            </li>
            <li>
              <span className="mono">invest / recall</span>
              <span className="allowed">Spare cash, to Blend and back</span>
            </li>
            <li>
              <span className="mono">add_bill</span>
              <span className="owner">Owner only</span>
            </li>
            <li>
              <span className="mono">set_payee</span>
              <span className="owner">Owner only</span>
            </li>
            <li>
              <span className="mono">withdraw</span>
              <span className="never">Never</span>
            </li>
          </ul>
        </div>
      </section>

      <section className="l-cta">
        <h2 className="serif">Give your bills a fisc</h2>
        <div className="l-actions">
          <a className="btn primary" href={APP}>
            Open app
          </a>
          <a className="btn" href={`${REPO}#readme`}>
            Read the docs
          </a>
        </div>
      </section>

      <footer className="l-foot">
        <a href={REPO}>Source on GitHub</a>
      </footer>
    </div>
  );
}
