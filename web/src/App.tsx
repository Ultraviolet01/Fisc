import { useCallback, useEffect, useMemo, useState } from "react";
import deployment from "../../deployments/testnet.json";
import { act, connectFreighter, councilSnapshot, proposeToCouncil, demoSigner, snapshot, txUrl, type CouncilSnapshot, type Signer, type Snapshot } from "./chain.ts";
import { buildAction, KINDS, type Kind, type Params } from "./councilActions.ts";
import { checkLabel, dueText, enumIndex, fmt, isFraudSignal, reasonText, refusal, roleOf, short, toUnits, type Role } from "./model.ts";

const vaultId = new URLSearchParams(location.search).get("vault") ?? deployment.vault;
const PAYEE = ["Not approved", "Approved", "Blocked"];
const NAMES: Record<string, string> = Object.fromEntries(
  Object.entries(deployment.payees).map(([k, v]) => [v, k === "fraud" ? "unknown account" : k[0].toUpperCase() + k.slice(1)]),
);

type Toast = { kind: "ok" | "err"; text: string; hash?: string };

export function App() {
  const [snap, setSnap] = useState<Snapshot>();
  const [loadErr, setLoadErr] = useState<string>();
  const [signer, setSigner] = useState<Signer>();
  const [busy, setBusy] = useState<string>();
  const [toast, setToast] = useState<Toast>();
  const [council, setCouncil] = useState<CouncilSnapshot>();

  const load = useCallback(async () => {
    try {
      const v = await snapshot(vaultId);
      setSnap(v);
      // When the owner is a contract, it is the council: read its members and proposals.
      setCouncil(v.owner.startsWith("C") ? await councilSnapshot(v.owner).catch(() => undefined) : undefined);
      setLoadErr(undefined);
    } catch (e) {
      setLoadErr(refusal(e));
    }
  }, []);
  useEffect(() => {
    load();
    const t = setInterval(load, 20_000);
    return () => clearInterval(t);
  }, [load]);

  const role: Role = snap ? roleOf(signer?.address, snap, council?.members) : "viewer";

  const run = async (label: string, method: string, args?: object, contractId = vaultId) => {
    if (!signer) return;
    setBusy(label);
    setToast(undefined);
    try {
      const hash = await act(contractId, signer, method, args);
      setToast({ kind: "ok", text: `${label}: done`, hash });
      await load();
    } catch (e) {
      setToast({ kind: "err", text: `${label}: ${refusal(e)}` });
    } finally {
      setBusy(undefined);
    }
  };

  const propose: Propose = async (kind, params) => {
    if (!signer || !snap || !council) return;
    const label = "Propose";
    setBusy(label);
    setToast(undefined);
    try {
      const { action, memo } = buildAction(kind, params, vaultId, snap.agent);
      const hash = await proposeToCouncil(council.id, signer, action, memo);
      setToast({ kind: "ok", text: `Proposed: ${memo}. It needs ${council.threshold} approvals, yours included.`, hash });
      await load();
    } catch (e) {
      setToast({ kind: "err", text: `${label}: ${refusal(e)}` });
    } finally {
      setBusy(undefined);
    }
  };

  return (
    <div className="page">
      <Header snap={snap} signer={signer} role={role} onSigner={setSigner} />
      {loadErr && <div className="banner err">Could not read the vault: {loadErr}</div>}
      {snap?.paused && (
        <div className="banner stop">
          Vault paused. Nothing leaves it until the owner unpauses.
          {role === "owner" && (
            <button disabled={!!busy} onClick={() => run("Unpause", "unpause")}>Unpause</button>
          )}
        </div>
      )}
      {toast && (
        <div className={`banner ${toast.kind}`} role="status">
          {toast.text}
          {toast.hash && (
            <a href={txUrl(toast.hash)} target="_blank" rel="noreferrer">view transaction</a>
          )}
          <button className="link" onClick={() => setToast(undefined)}>dismiss</button>
        </div>
      )}
      {busy && <div className="banner wait">{busy}: waiting for signature and the network…</div>}
      {!snap ? (
        !loadErr && <p className="muted">Reading the vault from Stellar testnet…</p>
      ) : (
        <>
          <Stats snap={snap} />
          {council && <Council council={council} snap={snap} me={signer?.address} role={role} busy={!!busy} run={run} propose={propose} />}
          <NeedsYou snap={snap} role={role} busy={!!busy} run={run} propose={propose} council={council} />
          <Bills snap={snap} />
          {(role === "owner" || role === "guardian") && <Controls snap={snap} role={role} busy={!!busy} run={run} />}
          <Rules snap={snap} />
        </>
      )}
      <footer>
        Vault <a href={`https://stellar.expert/explorer/testnet/contract/${vaultId}`} target="_blank" rel="noreferrer">{short(vaultId)}</a> on Stellar testnet ·{" "}
        <a href="https://github.com/Ultraviolet01/Fisc" target="_blank" rel="noreferrer">source</a>
      </footer>
    </div>
  );
}

function Header({ snap, signer, role, onSigner }: { snap?: Snapshot; signer?: Signer; role: Role; onSigner: (s?: Signer) => void }) {
  const [err, setErr] = useState<string>();
  const [showKey, setShowKey] = useState(false);
  const [secret, setSecret] = useState("");
  const roleText: Record<Role, string> = {
    owner: "Owner: you can approve, change rules and withdraw",
    member: "Council member: you vote on owner actions",
    guardian: "Guardian: you can pause, block and reject",
    agent: "Agent key: the dashboard has nothing for this key to do",
    viewer: snap && signer ? "Viewer: this account has no role in this vault" : "Read-only",
  };
  return (
    <header>
      <div className="brand">
        <span className="mark" aria-hidden>F</span>
        <div>
          <h1>Fisc</h1>
          <p className="muted">Bills paid by an agent that can only pay what you listed</p>
        </div>
      </div>
      <div className="who">
        <span className={`role ${role}`}>{roleText[role]}</span>
        {signer ? (
          <>
            <code title={signer.address}>{short(signer.address)}</code>
            <button className="ghost" onClick={() => onSigner(undefined)}>Disconnect</button>
          </>
        ) : (
          <>
            <button
              onClick={async () => {
                setErr(undefined);
                try {
                  onSigner(await connectFreighter());
                } catch (e) {
                  setErr(refusal(e));
                }
              }}
            >
              Connect Freighter
            </button>
            <button className="ghost" onClick={() => setShowKey((v) => !v)}>Use a testnet key</button>
          </>
        )}
      </div>
      {showKey && !signer && (
        <form
          className="keyform"
          onSubmit={(e) => {
            e.preventDefault();
            try {
              onSigner(demoSigner(secret));
              setSecret("");
              setShowKey(false);
            } catch {
              setErr("That is not a Stellar secret key");
            }
          }}
        >
          <label>
            Testnet secret key (kept in this tab's memory only, never sent or stored). Never paste a mainnet key.
            <input type="password" autoComplete="off" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder="S…" />
          </label>
          <button type="submit">Use key</button>
        </form>
      )}
      {err && <div className="banner err">{err}</div>}
    </header>
  );
}

function Stats({ snap }: { snap: Snapshot }) {
  const invested = snap.positions.reduce((t, [, v]) => t + BigInt(v), 0n);
  const daysLeft = Math.floor((Number(snap.agentExpires) - Date.now() / 1000) / 86400);
  const used = Number((snap.spentToday * 100n) / (snap.policy.daily_cap || 1n));
  return (
    <section className="stats" aria-label="Treasury">
      <Stat label="Balance" value={fmt(snap.balance)} unit="USDC" />
      <Stat label="Cash buffer" value={fmt(snap.policy.cash_buffer)} note="the agent never pays below this" />
      <Stat label="Bills due in 14 days" value={fmt(snap.dueSoon)} note="kept in the vault, never invested" />
      <Stat label="In savings" value={fmt(invested)} unit="USDC" note={`spare cash the agent may still move: ${fmt(snap.spare)}`} />
      <Stat
        label="Agent key"
        value={daysLeft >= 0 ? `${daysLeft} days` : "expired"}
        note={daysLeft >= 0 ? "left before the owner must renew it" : "the agent can do nothing until the owner renews it"}
      />
      <div className="stat">
        <span className="label">Agent spent, last 24h</span>
        <span className="value">
          {fmt(snap.spentToday)} <small>of {fmt(snap.policy.daily_cap)}</small>
        </span>
        <span className="meter" aria-hidden>
          <span style={{ width: `${Math.min(100, used)}%` }} />
        </span>
      </div>
    </section>
  );
}

function Stat({ label, value, unit, note }: { label: string; value: string; unit?: string; note?: string }) {
  return (
    <div className="stat">
      <span className="label">{label}</span>
      <span className="value">
        {value} {unit && <small>{unit}</small>}
      </span>
      {note && <span className="note">{note}</span>}
    </div>
  );
}

type Run = (label: string, method: string, args?: object, contractId?: string) => Promise<void>;
type Propose = (kind: Kind, params: Params) => Promise<void>;

function ProposeForm({ snap, busy, propose }: { snap: Snapshot; busy: boolean; propose: Propose }) {
  const [kind, setKind] = useState<Kind>("approve-bill");
  const [proposal, setProposal] = useState("");
  const [address, setAddress] = useState("");
  const [amount, setAmount] = useState("");
  const [days, setDays] = useState("90");
  const fields = KINDS.find((k) => k.kind === kind)!.fields;
  const open = snap.proposals.filter((p) => enumIndex(p.status, ["Open", "Approved", "Rejected"]) === 0);
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    let units: bigint | undefined;
    try { units = amount ? toUnits(amount) : undefined; } catch { units = undefined; }
    propose(kind, {
      proposal: proposal ? Number(proposal) : undefined,
      address: address.trim() || undefined,
      amount: units,
      days: days ? Number(days) : undefined,
    });
  };
  return (
    <form className="propose" onSubmit={submit}>
      <h3>Propose an action</h3>
      <label>
        Action
        <select value={kind} onChange={(e) => setKind(e.target.value as Kind)}>
          {KINDS.map((k) => <option key={k.kind} value={k.kind}>{k.label}</option>)}
        </select>
      </label>
      {fields.includes("proposal") && (
        <label>
          Bill
          <select value={proposal} onChange={(e) => setProposal(e.target.value)} required>
            <option value="">{open.length ? "Choose a proposal" : "No bill is waiting"}</option>
            {open.map((p) => (
              <option key={p.id} value={p.id}>#{p.id}: {snap.bills.find((b) => b.id === p.bill_id)?.memo ?? `bill ${p.bill_id}`}, {fmt(p.amount)}</option>
            ))}
          </select>
        </label>
      )}
      {fields.includes("address") && (
        <label>Account<input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="G…" required /></label>
      )}
      {fields.includes("amount") && (
        <label>Amount<input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" placeholder="0.00" required /></label>
      )}
      {fields.includes("days") && (
        <label>Days<input value={days} onChange={(e) => setDays(e.target.value)} inputMode="numeric" required /></label>
      )}
      <button type="submit" disabled={busy}>Propose</button>
    </form>
  );
}

const MEMBER_NAMES: Record<string, string> = Object.fromEntries(
  Object.entries((deployment as { council_members?: Record<string, string> }).council_members ?? {}).map(([k, v]) => [v, k === "ceo" ? "CEO" : k[0].toUpperCase() + k.slice(1)]),
);
const who = (a: string) => MEMBER_NAMES[a] ?? short(a);

function Council({ council, snap, me, role, busy, run, propose }: { council: CouncilSnapshot; snap: Snapshot; me?: string; role: Role; busy: boolean; run: Run; propose: Propose }) {
  const now = Date.now() / 1000;
  return (
    <section>
      <h2>Owners' council</h2>
      <p className="muted">
        The vault's owner is a council of {council.members.length} ({council.members.map(who).join(", ")}). Any owner action needs{" "}
        {council.threshold} approvals, and every proposal and vote is a transaction on Stellar.
      </p>
      <ul className="proposals">
        {council.proposals.map((p) => {
          const status = ["Open", "Executed", "Rejected"][enumIndex(p.status, ["Open", "Executed", "Rejected"])];
          const live = status === "Open" && Number(p.expires) > now;
          const votes = p.approvals.filter((a) => council.members.includes(a)).length;
          const voted = me && (p.approvals.includes(me) || p.objections.includes(me));
          return (
            <li key={p.id}>
              <div className="what">
                <strong>{p.memo}</strong>
                <span className="muted">
                  #{p.id} · proposed by {who(p.proposer)} · {status === "Open" && !live ? "expired" : status.toLowerCase()}
                </span>
                <span className="muted">
                  For: {p.approvals.map(who).join(", ") || "nobody"} ({votes} of {council.threshold})
                  {p.objections.length > 0 && ` · Against: ${p.objections.map(who).join(", ")}`}
                </span>
              </div>
              <div className="actions">
                {role === "member" && live && !voted && (
                  <>
                    <button disabled={busy} onClick={() => run(`Approve #${p.id}`, "approve", { member: me, id: p.id }, council.id)}>Approve</button>
                    <button className="ghost" disabled={busy} onClick={() => run(`Object to #${p.id}`, "object", { member: me, id: p.id }, council.id)}>Object</button>
                  </>
                )}
                {role === "member" && live && votes >= council.threshold && (
                  <button disabled={busy} onClick={() => run(`Execute #${p.id}`, "execute", { id: p.id }, council.id)}>Execute</button>
                )}
                {role !== "member" && live && <span className="muted">Council members vote</span>}
              </div>
            </li>
          );
        })}
      </ul>
      {role === "member" ? (
        <ProposeForm snap={snap} busy={busy} propose={propose} />
      ) : (
        <p className="muted">Council members sign in to propose and vote.</p>
      )}
    </section>
  );
}

function NeedsYou({ snap, role, busy, run, propose, council }: { snap: Snapshot; role: Role; busy: boolean; run: Run; propose: Propose; council?: CouncilSnapshot }) {
  const open = snap.proposals.filter((p) => enumIndex(p.status, ["Open", "Approved", "Rejected"]) === 0);
  const memo = (id: number) => snap.bills.find((b) => b.id === id)?.memo ?? `bill #${id}`;
  return (
    <section>
      <h2>
        Needs you <span className="count">{open.length}</span>
      </h2>
      {open.length === 0 ? (
        <p className="muted empty">Nothing is waiting. The agent pays what fits your rules and brings you the rest.</p>
      ) : (
        <ul className="proposals">
          {open.map((p) => {
            const fraud = isFraudSignal(p.reason);
            const blocked = snap.payees[p.payee] === 2;
            return (
              <li key={p.id} className={fraud ? "fraud" : ""}>
                <div className="what">
                  <strong>{memo(p.bill_id)}</strong>
                  <span className="amount">{fmt(p.amount)} USDC</span>
                  <span className="muted">
                    to <code title={p.payee}>{short(p.payee)}</code> {NAMES[p.payee] && `(${NAMES[p.payee]})`} · proposal #{p.id}
                  </span>
                  <span className={`why ${fraud ? "danger" : ""}`}>{fraud ? "Possible fraud: " : "Why: "}{reasonText(p.reason)}</span>
                </div>
                <div className="actions">
                  {role === "owner" && !blocked && (
                    <button
                      disabled={busy}
                      onClick={() => {
                        if (fraud && !confirm(`The agent flagged this as possible fraud: ${reasonText(p.reason)}.\n\nPay ${fmt(p.amount)} USDC to ${p.payee} anyway?`)) return;
                        run(`Approve #${p.id}`, "approve", { proposal_id: p.id });
                      }}
                    >
                      Approve and pay
                    </button>
                  )}
                  {(role === "owner" || role === "guardian") && (
                    <>
                      <button className="ghost" disabled={busy} onClick={() => run(`Reject #${p.id}`, "reject", { caller: currentCaller(snap, role), proposal_id: p.id })}>
                        Reject
                      </button>
                      {!blocked && (
                        <button className="danger" disabled={busy} onClick={() => run("Block payee", "block_payee", { caller: currentCaller(snap, role), payee: p.payee })}>
                          Block payee
                        </button>
                      )}
                    </>
                  )}
                  {blocked && <span className="muted">Payee blocked: reject this to close it</span>}
                  {role === "member" && !blocked && (() => {
                    const memoText = `Approve and pay the agent's proposal #${p.id}`;
                    const already = council?.proposals.some((c) => c.memo === memoText && enumIndex(c.status, ["Open", "Executed", "Rejected"]) === 0);
                    return already ? (
                      <span className="muted">Proposed to the council: vote below</span>
                    ) : (
                      <button
                        disabled={busy}
                        onClick={() => {
                          if (fraud && !confirm(`The agent flagged this as possible fraud: ${reasonText(p.reason)}.\n\nPropose paying ${fmt(p.amount)} USDC to ${p.payee} anyway?`)) return;
                          propose("approve-bill", { proposal: p.id });
                        }}
                      >
                        Propose approval
                      </button>
                    );
                  })()}
                  {role === "viewer" && <span className="muted">{snap.owner.startsWith("C") ? "The owners' council decides" : "Connect the owner's wallet to decide"}</span>}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

const currentCaller = (snap: Snapshot, role: Role) => (role === "owner" ? snap.owner : snap.guardian);

function Bills({ snap }: { snap: Snapshot }) {
  const bills = [...snap.bills].sort((a, b) => Number(b.active) - Number(a.active) || Number(a.next_due - b.next_due));
  return (
    <section>
      <h2>Bills you listed</h2>
      <p className="muted">The agent can only pay these, to this payee, for this amount, when due. It cannot add or change one.</p>
      <div className="table">
        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>Bill</th>
              <th>Payee</th>
              <th className="num">Amount</th>
              <th>Schedule</th>
              <th>Agent's status</th>
            </tr>
          </thead>
          <tbody>
            {bills.map((b) => {
              const c = b.active ? checkLabel(snap.checks[b.id] ?? -1) : { text: "Paid / closed", tone: "wait" as const };
              const ps = snap.payees[b.payee] ?? 0;
              return (
                <tr key={b.id} className={b.active ? "" : "done"}>
                  <td>{b.id}</td>
                  <td>{b.memo}</td>
                  <td>
                    <code title={b.payee}>{short(b.payee)}</code> <span className={`chip p${ps}`}>{PAYEE[ps]}</span>
                  </td>
                  <td className="num">{fmt(b.amount)}</td>
                  <td>
                    {b.period > 0n ? `every ${Number(b.period) / 86400} days` : "once"}
                    {b.active && <span className="muted"> · {dueText(b.next_due)}</span>}
                  </td>
                  <td>
                    <span className={`tone ${c.tone}`}>{c.text}</span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function Controls({ snap, role, busy, run }: { snap: Snapshot; role: Role; busy: boolean; run: Run }) {
  const caller = currentCaller(snap, role);
  const payees = useMemo(() => Object.entries(snap.payees), [snap.payees]);
  return (
    <section>
      <h2>{role === "owner" ? "Owner controls" : "Guardian controls"}</h2>
      <div className="grid">
        <div className="card">
          <h3>Emergency</h3>
          {snap.paused ? (
            role === "owner" ? (
              <button disabled={busy} onClick={() => run("Unpause", "unpause")}>Unpause the vault</button>
            ) : (
              <p className="muted">Paused. Only the owner can unpause.</p>
            )
          ) : (
            <button className="danger" disabled={busy} onClick={() => run("Pause", "pause", { caller })}>Pause all payments</button>
          )}
        </div>
        <div className="card">
          <h3>Payees</h3>
          <ul className="payees">
            {payees.map(([a, s]) => (
              <li key={a}>
                <span className="who-line">
                  <code title={a}>{short(a)}</code> {NAMES[a] && <span className="muted">{NAMES[a]}</span>} <span className={`chip p${s}`}>{PAYEE[s]}</span>
                </span>
                <span className="actions">
                  {role === "owner" && s !== 1 && (
                    <button className="ghost" disabled={busy} onClick={() => {
                      if (s === 0 && !confirm(`Approve ${a}?\n\nThe agent will be able to pay this account's listed bills alone, inside your limits. Only approve accounts you have verified.`)) return;
                      run(s === 2 ? "Unblock payee" : "Approve payee", "set_payee", { payee: a, status: s === 2 ? 0 : 1 });
                    }}>
                      {s === 2 ? "Unblock" : "Approve"}
                    </button>
                  )}
                  {s !== 2 && (
                    <button className="ghost danger" disabled={busy} onClick={() => run("Block payee", "block_payee", { caller, payee: a })}>Block</button>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </div>
        {role === "owner" && <AddBill busy={busy} run={run} />}
        {role === "owner" && <Limits snap={snap} busy={busy} run={run} />}
      </div>
    </section>
  );
}

function AddBill({ busy, run }: { busy: boolean; run: Run }) {
  const [f, setF] = useState({ payee: "", amount: "", memo: "", due: new Date().toISOString().slice(0, 10), every: "0" });
  const [err, setErr] = useState<string>();
  return (
    <form
      className="card"
      onSubmit={async (e) => {
        e.preventDefault();
        setErr(undefined);
        try {
          if (!/^G[A-Z2-7]{55}$/.test(f.payee.trim())) throw new Error("The payee must be a Stellar account (G…)");
          if (!f.memo.trim()) throw new Error("Name the bill");
          const amount = toUnits(f.amount);
          const due = BigInt(Math.floor(new Date(`${f.due}T00:00:00`).getTime() / 1000));
          await run("Add bill", "add_bill", { payee: f.payee.trim(), amount, period: BigInt(Number(f.every) * 86400), first_due: due, memo: f.memo.trim() });
          setF({ ...f, payee: "", amount: "", memo: "" });
        } catch (e) {
          setErr(refusal(e));
        }
      }}
    >
      <h3>List a bill</h3>
      <label>Bill name<input value={f.memo} onChange={(e) => setF({ ...f, memo: e.target.value })} placeholder="Northwind Hosting, December" /></label>
      <label>Payee account<input value={f.payee} onChange={(e) => setF({ ...f, payee: e.target.value })} placeholder="G…" spellCheck={false} /></label>
      <div className="row">
        <label>Amount (USDC)<input value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} inputMode="decimal" placeholder="1240.00" /></label>
        <label>First due<input type="date" value={f.due} onChange={(e) => setF({ ...f, due: e.target.value })} /></label>
        <label>Repeats
          <select value={f.every} onChange={(e) => setF({ ...f, every: e.target.value })}>
            <option value="0">Once</option>
            <option value="7">Weekly</option>
            <option value="30">Every 30 days</option>
          </select>
        </label>
      </div>
      {err && <p className="error">{err}</p>}
      <button disabled={busy}>Add bill</button>
    </form>
  );
}

function Limits({ snap, busy, run }: { snap: Snapshot; busy: boolean; run: Run }) {
  const [f, setF] = useState({ cap: fmt(snap.policy.per_payment_cap), day: fmt(snap.policy.daily_cap), buffer: fmt(snap.policy.cash_buffer) });
  const [err, setErr] = useState<string>();
  return (
    <form
      className="card"
      onSubmit={async (e) => {
        e.preventDefault();
        setErr(undefined);
        try {
          await run("Change limits", "set_policy", {
            policy: { per_payment_cap: toUnits(f.cap), daily_cap: toUnits(f.day), cash_buffer: toUnits(f.buffer) },
          });
        } catch (e) {
          setErr(refusal(e));
        }
      }}
    >
      <h3>Agent limits</h3>
      <label>Most it pays alone, per bill<input value={f.cap} onChange={(e) => setF({ ...f, cap: e.target.value })} inputMode="decimal" /></label>
      <label>Most it pays alone, per 24 hours<input value={f.day} onChange={(e) => setF({ ...f, day: e.target.value })} inputMode="decimal" /></label>
      <label>Cash buffer it never dips below<input value={f.buffer} onChange={(e) => setF({ ...f, buffer: e.target.value })} inputMode="decimal" /></label>
      {err && <p className="error">{err}</p>}
      <button disabled={busy}>Save limits</button>
    </form>
  );
}

function Rules({ snap }: { snap: Snapshot }) {
  return (
    <section>
      <h2>Who can do what</h2>
      <div className="grid three">
        <div className="card">
          <h3>Agent <code>{short(snap.agent)}</code></h3>
          <p>Pays a listed bill when it is due, the payee is approved, it is under {fmt(snap.policy.per_payment_cap)} and the 24-hour budget, and the buffer holds. Everything else, it hands to you.</p>
        </div>
        <div className="card">
          <h3>Guardian {snap.guardian && <code>{short(snap.guardian)}</code>}</h3>
          <p>Your Telegram bot. It can pause, block a payee or reject a proposal. It cannot unpause, approve or move money.</p>
        </div>
        <div className="card">
          <h3>Owner <code>{short(snap.owner)}</code></h3>
          <p>Lists bills, approves payees, sets limits, approves what the agent brings, withdraws. Even the owner cannot pay a blocked payee.</p>
        </div>
      </div>
    </section>
  );
}
