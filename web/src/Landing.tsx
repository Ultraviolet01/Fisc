// Landing page. The ship rides light while Fisc pays listed bills under the
// line, then loads past its load line when a bill needs the owner.

import { useEffect, useState } from "react";
import { APP, NAV, REPO, SiteNav, useReveal } from "./site";

const CONTAINER_COLORS = ["#0f5d5a", "#5b6870", "#c4922e", "#0f5d5a", "#d9e2e5", "#174a54", "#a9c6d0"];

/** Container stacks on deck: x position and how many boxes high. */
const STACKS = [
  [440, 2], [486, 3], [532, 3], [578, 4], [624, 3], [670, 4], [716, 3],
  [762, 4], [808, 3], [854, 4], [900, 3], [946, 3], [992, 2], [1038, 2],
];

function deckY(x: number) {
  // The deck slopes up toward the bow.
  return 352 - ((x - 250) * 30) / 940;
}

function Ship() {
  return (
    <g className="ship">
      <g className="ship-bob">
      {/* reflection under the hull */}
      <path d="M268 506 H1150 Q1170 506 1166 530 L1160 560 Q1155 572 1135 572 H300 Q275 572 270 548 Z" className="reflection" fill="#9cb8c0" />
      {/* bridge and funnel */}
      <rect x="282" y="208" width="96" height="146" fill="#e7eded" />
      <rect x="270" y="196" width="122" height="12" fill="#d5dfe0" />
      <rect x="322" y="150" width="30" height="46" fill="#0f5d5a" />
      <rect x="322" y="160" width="30" height="7" fill="#c4922e" />
      <path d="M398 118 V200 M386 132 H410" stroke="#12313b" strokeWidth="3" />
      {[0, 1, 2, 3].map((r) =>
        [0, 1, 2, 3, 4, 5].map((c) => (
          <rect key={`${r}-${c}`} x={294 + c * 13} y={226 + r * 26} width="8" height="7" fill={r === 0 ? "#12313b" : "#5b6870"} />
        )),
      )}
      {/* containers */}
      {STACKS.map(([x, h], i) =>
        Array.from({ length: h }, (_, j) => {
          const color = CONTAINER_COLORS[(i * 3 + j * 5) % CONTAINER_COLORS.length];
          const y = deckY(x + 22) - 24 * (j + 1);
          const light = color === "#d9e2e5" || color === "#a9c6d0";
          return (
            <g key={`${i}-${j}`}>
              <rect x={x} y={y} width="44" height="22" fill={color} />
              {light &&
                [8, 16, 24, 32].map((dx) => <line key={dx} x1={x + dx} x2={x + dx} y1={y + 4} y2={y + 18} stroke="#8fa7ad" strokeWidth="1" />)}
            </g>
          );
        }),
      )}
      {/* hull */}
      <path d="M250 356 L1192 324 L1150 504 L264 506 Z" fill="#12313b" />
      <path d="M262 380 L1180 352" stroke="#25454f" strokeWidth="1.5" />
      <rect x="264" y="492" width="886" height="12" fill="#0b5c55" />
      <text x="1070" y="398" fill="#ffffff" fontFamily="Fraunces, serif" fontWeight="600" fontSize="24" letterSpacing="3">
        FISC
      </text>
      <circle cx="1166" cy="392" r="5" fill="none" stroke="#8fa7ad" strokeWidth="1.5" />
      {/* the load line */}
      <g className="mark">
        <path d="M700 470 H760" stroke="#c4922e" strokeWidth="2" />
        <circle cx="730" cy="470" r="11" fill="none" stroke="#c4922e" strokeWidth="2" />
        <text x="776" y="475" fill="#ffffff" fontFamily="Fraunces, serif" fontWeight="600" fontSize="15">
          Your line
        </text>
        <text x="852" y="475" fill="#c9d6d9" fontFamily="Hanken Grotesk, sans-serif" fontSize="12">
          the limit you set
        </text>
      </g>
      </g>
    </g>
  );
}

function Compass() {
  return (
    <g transform="translate(1290 120)" className="compass-rose" stroke="#a7b4b7" fill="none">
      <text className="compass-n" x="0" y="-52" textAnchor="middle" fill="#5f7378" stroke="none" fontFamily="Fraunces, serif" fontWeight="600" fontSize="14">
        N
      </text>
      {/* The card swings with the swell, like a ship's compass. */}
      <g className="compass-swing">
      <circle r="40" />
      <circle r="32" />
      {Array.from({ length: 24 }, (_, i) => {
        const a = (i * Math.PI) / 12;
        return <line key={i} x1={Math.sin(a) * 32} y1={-Math.cos(a) * 32} x2={Math.sin(a) * 40} y2={-Math.cos(a) * 40} />;
      })}
      <path d="M-46 0 H46 M0 -46 V46" />
      <path d="M0 -34 L6 0 L0 6 L-6 0 Z" fill="#c4922e" stroke="none" />
      <path d="M0 34 L6 0 L0 -6 L-6 0 Z" fill="#8fa7ad" stroke="none" />
      </g>
    </g>
  );
}

/** A row of wave crests. Each row drifts sideways in a seamless loop (one
 * crest spacing per cycle), at its own speed and direction. */
function Waves({ y, offset = 0, speed = "slow" }: { y: number; offset?: number; speed?: "slow" | "mid" | "fast" | "back" }) {
  return (
    <g className={`waves ${speed}`} stroke="#ffffff" strokeWidth="1.5" opacity="0.8" fill="none">
      {Array.from({ length: 24 }, (_, i) => {
        const x = offset - 70 + i * 70;
        return <path key={i} d={`M${x} ${y} q16 -5 32 0`} />;
      })}
    </g>
  );
}

/** True on phone and small tablet widths, where the scene frames the whole ship. */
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

function Scene() {
  // Desktop fills the width and crops top and bottom; narrow screens show
  // the whole ship, from the mast to the water under the hull.
  const narrow = useNarrow();
  return (
    <div className="scene" role="img" aria-label="A container ship marked with its load line. Light loads stay under the line; a heavy one sinks past it and waits for the owner.">
      <div className="scene-caption">
        <div className="cap light">
          <b className="serif">A bill inside your limit</b>
          <span>Under the line, so Fisc pays it alone</span>
        </div>
        <div className="cap heavy">
          <b className="serif">A bill over your limit</b>
          <span>Over the line, so it waits for your signature</span>
        </div>
      </div>
      <svg viewBox={narrow ? "200 96 1060 544" : "0 0 1440 640"} preserveAspectRatio={narrow ? "xMidYMid meet" : "xMidYMax slice"} aria-hidden="true">
        <g className="sky" stroke="#e3e9e9" strokeWidth="1">
          {[120, 330, 540, 750, 960, 1170, 1380].map((x) => (
            <line key={x} x1={x} x2={x} y1="0" y2="430" />
          ))}
          <line x1="0" x2="1440" y1="150" y2="150" />
          <line x1="0" x2="1440" y1="300" y2="300" />
        </g>
        <Compass />
        <rect className="sea" x="0" y="430" width="1440" height="210" fill="#b3cfd6" />
        <line className="sea-edge" x1="0" x2="1440" y1="430" y2="430" stroke="#93b3bc" strokeWidth="2" />
        <Waves y={452} offset={20} speed="fast" />
        <Ship />
        {/* water in front of the hull, so the ship sinks into it */}
        <rect className="front-water" x="0" y="500" width="1440" height="154" fill="#b3cfd6" opacity="0.92" />
        <Waves y={506} speed="mid" />
        <Waves y={560} offset={35} speed="back" />
        <Waves y={620} speed="slow" />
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
          Fake invoice?
          <br />
          Your agent can't pay it
        </h1>
        <div className="l-hero-row">
          <p>
            Fisc is an AI treasury agent for small companies on Stellar. It pays the bills you listed, keeps cash for what is coming and puts
            spare cash to work. It can't pay an account you haven't approved, even if it is tricked or its key is stolen: a Soroban vault
            refuses the payment.
          </p>
          <div className="l-actions">
            <a className="btn primary" href={APP}>
              Open app
            </a>
            <a className="btn" href={`${REPO}#see-it-in-one-command`}>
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
        <a className="l-more" href={`${REPO}#architecture`}>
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
          <a className="l-more light" href={`${REPO}#why-the-agent-cannot-go-rogue`}>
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
          <a className="btn" href="/docs">
            Read the docs
          </a>
        </div>
      </section>

      <footer className="l-foot">
        {NAV.map(([href, label]) => (
          <a key={href} href={href}>
            {label}
          </a>
        ))}
        <a href={REPO}>Source on GitHub</a>
      </footer>
    </div>
  );
}
