// Activity: everything the vault recorded on chain, with a link to each transaction.

import { useState } from "react";
import { txUrl } from "../chain";
import { useSlider } from "../site";
import { type PageProps, Amount, Head, describeEvent, proposalStatus, usd, when } from "./shared";
import { paidByAgent } from "../model";
import { ExportButton } from "./export";

type Filter = "all" | "paid" | "waited" | "yield" | "changes";
const GROUPS: Record<Filter, string[] | null> = {
  all: null,
  paid: ["paid"],
  waited: ["proposed", "rejected"],
  yield: ["invest", "recall"],
  changes: ["bill", "billupd", "billdel", "payee", "policy", "agent", "target", "guardian", "owner", "pause", "unpause", "withdraw"],
};

export function Activity(p: PageProps) {
  const s = p.snap;
  const [filter, setFilter] = useState<Filter>("all");
  const [segRef, segInd] = useSlider<HTMLDivElement>(filter);
  const all = [...(p.events ?? [])].reverse();
  const rows = all.filter((e) => !GROUPS[filter] || GROUPS[filter]!.includes(e.kind));
  const paid = (p.events ?? []).filter((e) => e.kind === "paid");
  const moved = paid.reduce((t, e) => t + BigInt((e.value as [string, bigint])[1]), 0n);
  const alone = paid.filter((e) => paidByAgent(e.topic)).length;
  const waiting = s.proposals.filter((x) => proposalStatus(x) === "Open").length;
  const refused = s.proposals.filter((x) => proposalStatus(x) === "Rejected").length;

  return (
    <>
      <Head title="Activity" sub="Every move, the rule it checked, and its proof on Stellar">
        <ExportButton vaultId={p.vaultId} company={p.name} snap={s} events={p.events} label="Export to Excel" />
      </Head>
      <div className="stat4">
        <section className="card card-pad">
          <span className="muted">Paid from the vault</span>
          <Amount raw={moved} size="mid" />
        </section>
        <section className="card card-pad">
          <span className="muted">Paid by Fisc alone</span>
          <div className="mid serif num">
            {alone}
            <small className="muted">of {paid.length} payments</small>
          </div>
        </section>
        <section className="card card-pad">
          <span className="muted">Waited for you</span>
          <div className="mid serif num">
            {waiting}
            <small className="brass-s">{waiting ? "still open" : "none open"}</small>
          </div>
        </section>
        <section className="card card-pad">
          <span className="muted">Refused</span>
          <div className="mid serif num">
            {refused}
            <small className="bad-s">rejected by you</small>
          </div>
        </section>
      </div>
      <section className="card table-card">
        <div className="tc-head">
          <div className="seg" ref={segRef}>
            {segInd}
            {(Object.keys(GROUPS) as Filter[]).map((f) => (
              <button key={f} className={filter === f ? "on" : ""} onClick={() => setFilter(f)}>
                {{ all: "All", paid: "Paid", waited: "Waited for you", yield: "Yield", changes: "Rule changes" }[f]}
              </button>
            ))}
          </div>
          <span className="muted small">{p.name} vault · last 7 days kept by the network</span>
        </div>
        {p.events === null ? (
          <div className="empty pad">Reading the vault's events from Stellar…</div>
        ) : rows.length === 0 ? (
          <div className="empty pad">Nothing here in the last 7 days. Every payment, proposal and rule change the vault makes shows here with its transaction.</div>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>When</th>
                <th>What happened</th>
                <th className="r">Amount</th>
                <th>Outcome</th>
                <th>Proof</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((e) => {
                const d = describeEvent(e, s);
                return (
                  <tr key={`${e.tx}${e.kind}${String(e.topic[1] ?? "")}`}>
                    <td className="muted">{when(e.at)}</td>
                    <td>{d.what}</td>
                    <td className="r num">{d.amount !== undefined ? usd(d.amount) : ""}</td>
                    <td>
                      <span className={`pill ${d.pill.cls}`}>{d.pill.label}</span>
                    </td>
                    <td>
                      <a className="mono small" href={txUrl(e.tx)} target="_blank" rel="noreferrer">
                        {e.tx.slice(0, 8)}…
                      </a>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        <div className="tc-foot muted small">
          Showing {rows.length} of {all.length}
        </div>
      </section>
    </>
  );
}
