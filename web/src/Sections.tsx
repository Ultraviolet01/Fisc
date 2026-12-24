// A company with two vaults: its combined total, and the switch between bills and savings.

import type { Snapshot } from "./chain";
import type { Group } from "./pairs";
import { amt, invested, usd } from "./pages/shared";

const worth = (s: Snapshot) => s.balance + invested(s);

export function Sections(props: { group: Group; selected: string; snaps: Record<string, Snapshot | undefined>; waiting: (s?: Snapshot) => number; onSelect: (vault: string) => void }) {
  const { main, savings, name } = props.group;
  const bills = props.snaps[main.vault];
  const saved = props.snaps[savings!.vault];
  const tab = (vault: string, label: string, token: string, s?: Snapshot) => {
    const n = props.waiting(s);
    return (
      <button role="tab" aria-selected={props.selected === vault} className={props.selected === vault ? "on" : ""} onClick={() => props.onSelect(vault)}>
        <b>
          {label}
          {n > 0 && <span className="count" aria-label={`${n} waiting for you`}>{n}</span>}
        </b>
        <span className="num">{s ? usd(worth(s)) : "…"} <span className="muted">{token}</span></span>
      </button>
    );
  };
  return (
    <section className="sections card" aria-label={`${name}: bills and savings`}>
      <div className="sections-total">
        <span className="muted small">{name}, in all</span>
        <span className="num serif">{bills && saved ? amt(worth(bills) + worth(saved)) : "Reading…"}</span>
        {bills && saved && (
          <span className="small num">
            {usd(worth(bills))} Circle USDC <span className="muted">+</span> {usd(worth(saved))} Blend USDC
          </span>
        )}
      </div>
      <div className="sections-tabs" role="tablist">
        {tab(main.vault, "Bills", "Circle USDC", bills)}
        {tab(savings!.vault, "Savings", "Blend USDC", saved)}
      </div>
    </section>
  );
}
