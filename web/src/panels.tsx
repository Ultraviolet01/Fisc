// Overlay panels: connecting, creating a company's vault, and the owner's edits.

import { useEffect, useState } from "react";
import deployment from "../../deployments/testnet.json";
import { savingsName } from "./pairs";
import { openVault } from "./open";
import { BLEND_USDC, CIRCLE_USDC, onlySaves, type CompanyKind } from "./savings";
import { tokenName } from "./pages/shared";
import { accountProblem, cleanAddress, grouped } from "./address";
import { act, connectFreighter, demoSigner, deposit, olderBills, tokenBalance, txUrl, type Policy, type Signer, type Snapshot } from "./chain";
import { Ledger, Shield, Wallet, X } from "./icons";
import { bufferUnits, fmt, refusal, short, toUnits } from "./model";
import { duplicate, inVault, eachOf, INVOICE_BYTES, INVOICE_MAX, newRow, toBill, type InvoiceDraft, type VaultBill, type InvoiceReview, type Row } from "./invoices";
import { CSV_MAX, CSV_TEMPLATE, csvDuplicate, parseBillsCsv, type CsvBill } from "./billsCsv";
import { who } from "./pages/shared";

export function Overlay({ children, onClose }: { children: React.ReactNode; onClose?: () => void }) {
  useEffect(() => {
    if (!onClose) return;
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [onClose]);
  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose?.()}>
      {children}
    </div>
  );
}

function CloseButton({ onClose }: { onClose?: () => void }) {
  if (!onClose) return null;
  return (
    <button className="close" onClick={onClose} aria-label="Close">
      <X />
    </button>
  );
}

function Money({ label, value, onChange, hint }: { label: string; value: string; onChange: (v: string) => void; hint?: string }) {
  return (
    <label className="field">
      <span className="label">{label}</span>
      <span className="input-group">
        <input className="num" inputMode="decimal" value={value} onChange={(e) => onChange(e.target.value)} placeholder="0.00" />
        <span className="suffix">USDC</span>
      </span>
      {hint && <span className="hint">{hint}</span>}
    </label>
  );
}

/** The whole address under its box, which is too narrow to show it, or what is wrong with it. */
const AddressCheck = ({ value }: { value: string }) => {
  if (!value.trim()) return null;
  const problem = accountProblem(value);
  return problem ? <span className="hint bad">{problem}</span> : <span className="hint mono wrap-any">{grouped(value)}</span>;
};

// ------------------------------------------------------------------ connect

export function ConnectPanel({ onSigner, onLookAround }: { onSigner: (s: Signer) => void; onLookAround: () => void }) {
  const [error, setError] = useState<string | null>(null);
  // A pasted secret key is for automated tests only (/app?testkey); founders connect Freighter.
  const showKey = new URLSearchParams(window.location.search).has("testkey");
  const [secret, setSecret] = useState("");
  return (
    <Overlay>
      <section className="card panel center connect" role="dialog" aria-labelledby="connect-title">
        <a className="wordmark" href="/" aria-label="Fisc home">
          FISC
        </a>
        <h1 className="serif" id="connect-title">
          Connect your wallet to open your treasury
        </h1>
        <p className="lead">Your wallet owns your company's vault. Fisc never holds your key.</p>
        <button
          className="btn primary lg block"
          onClick={async () => {
            setError(null);
            try {
              onSigner(await connectFreighter());
            } catch (e) {
              setError(refusal(e));
            }
          }}
        >
          <Wallet />
          Connect Freighter
        </button>
        {showKey ? (
          <form
            className="key-form"
            onSubmit={(e) => {
              e.preventDefault();
              try {
                onSigner(demoSigner(secret));
              } catch {
                setError("That is not a Stellar secret key");
              }
            }}
          >
            <input type="password" autoComplete="off" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder="S… testnet secret key" aria-label="Testnet secret key" />
            <button className="btn" type="submit">
              Use key
            </button>
            <span className="muted tiny">Kept in this tab's memory only, never sent or stored. Never paste a mainnet key.</span>
          </form>
        ) : null}
        <button className="link new" onClick={onLookAround}>
          Look around the demo company without a wallet
        </button>
        <a className="link new" href="https://www.freighter.app" target="_blank" rel="noreferrer">
          New to Stellar? Get Freighter
        </a>
        {error && <p className="error">{error}</p>}
        <div className="promises">
          <div>
            <Ledger />
            Fisc pays only the bills you listed
          </div>
          <div>
            <Shield />
            The vault refuses anything else
          </div>
        </div>
        <a className="link new" href="/">
          Back to home
        </a>
      </section>
    </Overlay>
  );
}

// ------------------------------------------------------------ create company

export function CreatePanel(props: { signer: Signer; first: boolean; start?: CompanyKind; /** Add a savings vault to this company. */ savingsFor?: string; onClose?: () => void; onCreated: (vault: string, name: string) => void; onDemo: () => void }) {
  const [company, setCompany] = useState(props.savingsFor ? savingsName(props.savingsFor) : "");
  const [kind, setKind] = useState<CompanyKind>(props.start ?? "bills");
  const savings = kind === "savings";
  const [perPayment, setPerPayment] = useState("1000");
  const [perDay, setPerDay] = useState("2500");
  const [buffer, setBuffer] = useState(props.start === "savings" ? "0" : "500");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tx, setTx] = useState<string | null>(null);
  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const policy: Policy = { per_payment_cap: toUnits(perPayment), daily_cap: toUnits(perDay), cash_buffer: bufferUnits(buffer) };
      if (policy.daily_cap < policy.per_payment_cap) throw new Error("The 24-hour budget must be at least the per-payment cap");
      const { vault, hash } = await openVault(props.signer, kind, company.trim(), policy);
      setTx(hash);
      props.onCreated(vault, company.trim());
    } catch (e) {
      setError(refusal(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Overlay onClose={props.onClose}>
      <section className="card panel form" role="dialog" aria-labelledby="create-title">
        <div className="panel-top">
          <a className="wordmark small" href="/" aria-label="Fisc home">
            FISC
          </a>
          <span className="muted small">
            Signed in as <span className="mono ink">{short(props.signer.address)}</span>
          </span>
          <CloseButton onClose={props.onClose} />
        </div>
        <h1 className="serif" id="create-title">
          {props.savingsFor ? `Add savings to ${props.savingsFor}` : props.first ? "Name your first company" : "Add a company"}
        </h1>
        <p className="lead">{props.savingsFor ? `A second vault, owned by your wallet, that holds Blend's test USDC and lends it when you approve. The app shows it as ${props.savingsFor}'s savings. ` : <>Each company gets its own Fisc vault on Stellar testnet, owned by your wallet. {savings ? "This one keeps savings and lends them on Blend when you approve." : "You set the limits now; bills and payees come next."}</>}</p>
        {!props.savingsFor && <>
        <div className="field">
          <span className="label">What is it for?</span>
          <div className="seg" role="radiogroup" aria-label="What is it for?" style={{ alignSelf: "flex-start", marginBottom: 0 }}>
            {(["bills", "savings"] as const).map((k) => (
              <button key={k} type="button" role="radio" aria-checked={kind === k} className={kind === k ? "on" : ""} onClick={() => { setKind(k); setBuffer(k === "savings" ? "0" : "500"); }}>
                {k === "bills" ? "Pay bills (Circle USDC)" : "Savings (Blend USDC)"}
              </button>
            ))}
          </div>
          <span className="hint">A company holds one token, fixed when it is created.</span>
        </div>
        <label className="field">
          <span className="label">Company name</span>
          <input value={company} onChange={(e) => setCompany(e.target.value)} placeholder={savings ? "Acme Savings" : "Acme Labs"} autoFocus />
          <span className="hint">Signed on chain by you, so the Telegram bot and every browser show it.</span>
        </label>
        </>}
        {!savings && <div className="two">
          <Money label="Per payment" value={perPayment} onChange={setPerPayment} />
          <Money label="Per 24 hours" value={perDay} onChange={setPerDay} />
        </div>}
        <Money label="Cash buffer" value={buffer} onChange={setBuffer} hint={savings ? "Kept in cash and never lent. 0 lets Fisc propose lending all of it." : "Fisc never pays if the vault would hold less than this."} />

        <div className="facts">
          <div>
            <span>Fisc's agent</span>
            <span>
              {savings ? "Proposes lending spare cash; you approve each time." : "Pays listed bills inside your limits, proposes the rest."} Key valid 90 days: <span className="mono">{short(deployment.agent)}</span>
            </span>
          </div>
          <div>
            <span>Currency</span>
            <span>{savings ? "Blend's test USDC, the only token its testnet pool lends" : "Circle's USDC on Stellar testnet"}</span>
          </div>
          <div>
            <span>Code</span>
            <span>
              The Fisc vault code already uploaded to testnet: <span className="mono">{deployment.new_vault_wasm_hash.slice(0, 12)}…</span>
            </span>
          </div>
        </div>

        {error && <p className="error">{error}</p>}
        {tx && (
          <p className="muted small">
            Transaction{" "}
            <a className="mono" href={txUrl(tx)} target="_blank" rel="noreferrer">
              {tx.slice(0, 10)}…
            </a>
          </p>
        )}
        <button className="btn primary lg block" onClick={create} disabled={busy || !company.trim()}>
          {busy ? "Approve in your wallet" : "Create vault"}
        </button>
        <p className="muted tiny centered">Your wallet asks you to approve two transactions: the vault, then its name. Your account needs testnet XLM for the fee.</p>
        {props.first && (
          <button className="link new centered-block" onClick={props.onDemo}>
            Or open the demo company first
          </button>
        )}
      </section>
    </Overlay>
  );
}

// ------------------------------------------------------------------- limits

type Send = (label: string, method: string, args?: Record<string, unknown>, onSigned?: () => void) => Promise<boolean>;
/** One signed change from a panel: the button locks while the wallet is open, and the panel closes once it has signed. */
function useSigning(send: Send, onClose: () => void) {
  const [state, setState] = useState<"idle" | "wallet" | "failed">("idle");
  const sign = async (label: string, method: string, args: Record<string, unknown>) => {
    setState("wallet");
    setState((await send(label, method, args, onClose)) ? "idle" : "failed");
  };
  return { sign, waiting: state === "wallet", failed: state === "failed" };
}

export function LimitsPanel({ snap, send, problem, onClose, council }: { snap: Snapshot; send: Send; problem: string | null; onClose: () => void; council: boolean }) {
  const [perPayment, setPerPayment] = useState(fmt(snap.policy.per_payment_cap).replace(/,/g, ""));
  const [perDay, setPerDay] = useState(fmt(snap.policy.daily_cap).replace(/,/g, ""));
  const { sign, waiting, failed } = useSigning(send, onClose);
  const [buffer, setBuffer] = useState(fmt(snap.policy.cash_buffer).replace(/,/g, ""));
  const [error, setError] = useState<string | null>(null);
  const saves = onlySaves(snap);
  const save = async () => {
    setError(null);
    try {
      const policy = { per_payment_cap: toUnits(perPayment), daily_cap: toUnits(perDay), cash_buffer: bufferUnits(buffer) };
      if (policy.daily_cap < policy.per_payment_cap) throw new Error("The 24-hour budget must be at least the per-payment cap");
      await sign("Change limits", "set_policy", { policy });
    } catch (e) {
      setError(refusal(e));
    }
  };
  return (
    <Overlay onClose={onClose}>
      <section className="card panel form" role="dialog" aria-labelledby="limits-title">
        <div className="panel-top">
          <span className="panel-icon brass">
            <Ledger />
          </span>
          <CloseButton onClose={onClose} />
        </div>
        <h1 className="serif" id="limits-title">
          {saves ? "Cash to keep" : "Set your limits"}
        </h1>
        <p className="lead">{saves ? "Fisc never proposes lending this part of your savings." : "Fisc pays alone only listed bills to approved payees, and only up to these amounts. Anything else waits for you."}</p>
        {!saves && <div className="two">
          <Money label="Per payment" value={perPayment} onChange={setPerPayment} />
          <Money label="Per 24 hours" value={perDay} onChange={setPerDay} />
        </div>}
        <Money label="Cash buffer" value={buffer} onChange={setBuffer} hint={saves ? "0 lets Fisc propose lending all of it." : "Fisc never pays if the vault would hold less than this, and never lends it."} />
        {(error || (failed && problem)) && <p className="error">{error ?? problem}</p>}
        <button className="btn primary lg block" onClick={save} disabled={waiting}>
          {waiting ? "Approve it in your wallet…" : council ? "Propose to the council" : "Save limits"}
        </button>
        <p className="muted tiny centered">{council ? "Runs once enough council members approve it under Rules" : "Signed with your wallet and enforced by the vault contract"}</p>
      </section>
    </Overlay>
  );
}

// --------------------------------------------------------------------- bill

export function BillPanel({ vault, snap: now, send, problem, onClose, council }: { vault: string; snap: Snapshot; send: Send; problem: string | null; onClose: () => void; council: boolean }) {
  // Old closed bills count for the duplicate check too. If they can't be read, the agent still checks before it pays.
  const [older, setOlder] = useState<Snapshot["bills"]>([]);
  useEffect(() => { olderBills(vault, now.bills).then(setOlder, () => {}); }, [vault]);
  const snap = older.length ? { ...now, bills: [...older, ...now.bills] } : now;
  const known = Object.keys(snap.payees);
  const [f, setF] = useState({ memo: "", payee: "", amount: "", due: new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10), every: "0" });
  const { sign, waiting, failed } = useSigning(send, onClose);
  const [batch, setBatch] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    setError(null);
    try {
      if (!f.memo.trim()) throw new Error("Name the bill");
      const problem = accountProblem(f.payee);
      if (problem) throw new Error(problem);
      const amount = toUnits(f.amount);
      const due = BigInt(Math.floor(new Date(`${f.due}T00:00:00`).getTime() / 1000));
      await sign("Add bill", "add_bill", { payee: cleanAddress(f.payee), amount, period: BigInt(Number(f.every) * 86400), first_due: due, memo: f.memo.trim() });
    } catch (e) {
      setError(refusal(e));
    }
  };
  const status = snap.payees[cleanAddress(f.payee)];
  const copy = waiting ? null : inVault(f, snap.bills);
  return (
    <Overlay onClose={onClose}>
      <section className="card panel form" role="dialog" aria-labelledby="bill-title">
        <div className="panel-top">
          <span className="panel-icon brass">
            <Ledger />
          </span>
          <CloseButton onClose={onClose} />
        </div>
        <h1 className="serif" id="bill-title">
          Add a bill
        </h1>
        <p className="lead">What to pay, to whom, how much and when. The agent can pay only bills listed here, and can never change one.</p>
        {!batch && <CsvImport send={send} payees={snap.payees} bills={snap.bills} council={council} onDone={onClose} />}
        <InvoiceReader
          snap={snap}
          send={send}
          council={council}
          onBatch={setBatch}
          onDone={onClose}
          onDraft={(d) => setF({ ...f, memo: d.memo || f.memo, payee: d.payee, amount: d.amount, due: /^\d{4}-\d{2}-\d{2}$/.test(d.due) ? d.due : f.due })}
        />
        {!batch && (
          <>
            <label className="field">
              <span className="label">Bill</span>
              <input value={f.memo} onChange={(e) => setF({ ...f, memo: e.target.value })} placeholder="Northwind Hosting, January" />
            </label>
            <label className="field">
              <span className="label">Payee account</span>
              <input className="mono-input" list="known-payees" value={f.payee} onChange={(e) => setF({ ...f, payee: e.target.value })} placeholder="G…" spellCheck={false} />
              <AddressCheck value={f.payee} />
              <datalist id="known-payees">
                {known.map((a) => (
                  <option key={a} value={a}>
                    {who(a)}
                  </option>
                ))}
              </datalist>
              <span className="hint">
                {status === 1 ? "Approved payee: Fisc asks you before its first payment, then pays it alone when due, inside your caps." : status === 2 ? "Blocked payee: this bill will never be paid." : "Not approved yet: Fisc will bring this bill to you."}
              </span>
            </label>
            <div className="two">
              <Money label="Amount" value={f.amount} onChange={(v) => setF({ ...f, amount: v })} />
              <label className="field">
                <span className="label">First due</span>
                <input type="date" value={f.due} onChange={(e) => setF({ ...f, due: e.target.value })} />
              </label>
            </div>
            <label className="field">
              <span className="label">Repeats</span>
              <select value={f.every} onChange={(e) => setF({ ...f, every: e.target.value })}>
                <option value="0">Once</option>
                <option value="7">Every week</option>
                <option value="30">Every 30 days</option>
                <option value="365">Every year</option>
              </select>
            </label>
            {copy && <p className="small warn-text" role="status">Possible duplicate: {copy}. If you add it anyway, Fisc asks you before paying it.</p>}
            {(error || (failed && problem)) && <p className="error">{error ?? problem}</p>}
            <button className="btn primary lg block" onClick={save} disabled={waiting}>
              {waiting ? "Approve it in your wallet…" : council ? "Propose to the council" : "Add bill"}
            </button>
            <p className="muted tiny centered">Fisc pays it up to 3 days before it is due</p>
          </>
        )}
      </section>
    </Overlay>
  );
}

// ---------------------------------------------------------------- csv import

/** Many bills from one CSV file: every row checked first, then one signature per bill (Soroban runs one call per transaction). */
export function CsvImport({ send, payees, bills, council, onDone }: { send: Send; payees: Record<string, number>; bills: VaultBill[]; council: boolean; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<CsvBill[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  const [copies, setCopies] = useState<(string | null)[]>([]);
  const [done, setDone] = useState(0);
  const [running, setRunning] = useState(false);
  const [stopped, setStopped] = useState<string | null>(null);
  const load = async (file: File) => {
    setDone(0); setStopped(null);
    const r = parseBillsCsv(await file.text());
    setRows(r.bills); setErrors(r.errors);
    setCopies(r.bills.map((b, i) => csvDuplicate(r.bills, i, bills))); // against the vault as it is now, before any of these is added
  };
  const run = async () => {
    setRunning(true); setStopped(null);
    for (let i = done; i < rows.length; i++) {
      const b = rows[i];
      const ok = await send(`Add bill ${i + 1} of ${rows.length}`, "add_bill", { payee: b.payee, amount: b.amount, period: b.period, first_due: b.firstDue, memo: b.memo });
      if (!ok) { setStopped(`Stopped at bill ${i + 1} (line ${b.line}). Bills before it were added; press the button again to go on.`); setRunning(false); return; }
      setDone(i + 1);
    }
    setRunning(false);
    onDone();
  };
  const template = () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([CSV_TEMPLATE], { type: "text/csv" }));
    a.download = "fisc-bills-template.csv";
    a.click();
  };
  if (!open)
    return (
      <button type="button" className="link new" onClick={() => setOpen(true)}>
        Import many bills from a CSV file
      </button>
    );
  return (
    <div className="field csv-import">
      <span className="label">Import bills from CSV</span>
      <input type="file" accept=".csv,text/csv" aria-label="Bills CSV file" disabled={running} onChange={(e) => e.target.files?.[0] && load(e.target.files[0])} />
      <span className="hint">
        Columns: bill, payee, amount, due (YYYY-MM-DD), repeats (once, weekly, monthly, yearly or days). Up to {CSV_MAX} bills; every row is checked before anything is signed.{" "}
        <button type="button" className="link" onClick={template}>Download a template</button>
      </span>
      {errors.length > 0 && (
        <div className="error" role="alert">
          <strong>Nothing imported. Fix these lines:</strong>
          <ul>{errors.slice(0, 12).map((e) => <li key={e}>{e}</li>)}</ul>
        </div>
      )}
      {rows.length > 0 && (
        <>
          <table className="csv-table">
            <thead><tr><th>Bill</th><th>Payee</th><th>Amount</th><th>Due</th><th></th></tr></thead>
            <tbody>
              {rows.map((b, i) => (
                <tr key={b.line} className={i < done ? "done" : ""}>
                  <td>{b.memo}{copies[i] && <div className="small warn-text">Possible duplicate: {copies[i]}</div>}</td>
                  <td className="mono">{who(b.payee)}{payees[b.payee] === 1 ? "" : payees[b.payee] === 2 ? " (blocked)" : " (not approved)"}</td>
                  <td className="num">{fmt(b.amount)}</td>
                  <td>{new Date(Number(b.firstDue) * 1000).toISOString().slice(0, 10)}{b.period ? ` +${Number(b.period) / 86400}d` : ""}</td>
                  <td>{i < done ? "Added" : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {stopped && <p className="error">{stopped}</p>}
          <button type="button" className="btn primary block" onClick={run} disabled={running || done === rows.length}>
            {running ? `Signing ${done + 1} of ${rows.length}…` : done ? `Go on: add the other ${rows.length - done}` : `${council ? "Propose" : "Add"} all ${rows.length} bills (one signature each)`}
          </button>
          <span className="hint">Bills to a payee you have not approved are listed, but Fisc brings each one to you instead of paying it.</span>
        </>
      )}
    </div>
  );
}

// ------------------------------------------------------------ invoice reader

/** One file to the reader and back. The Claude key stays on the server. */
async function readInvoice(file: File, approved: string[]): Promise<InvoiceReview> {
  if (file.size > INVOICE_BYTES) throw new Error("The file is too large (3 MB at most)");
  const bytes = new Uint8Array(await file.arrayBuffer());
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  const r = await fetch("/api/read-invoice", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: file.name, data: btoa(bin), approved }) });
  const j = await r.json().catch(() => null);
  if (!j) throw new Error("The invoice reader is not available here. Type the bill in instead");
  if (!r.ok) throw new Error(j.error ?? `the reader answered ${r.status}`);
  return j;
}

/** Claude (Haiku) reads up to ten invoices into draft bills; Fisc's own checks can hold any of them. One fills the form; more become a list. */
export function InvoiceReader({ snap, send, council, onDraft, onBatch, onDone }: { snap: Snapshot; send: Send; council: boolean; onDraft: (d: InvoiceDraft) => void; onBatch: (on: boolean) => void; onDone: () => void }) {
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);
  const [signing, setSigning] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<InvoiceReview | null>(null);
  const approved = Object.keys(snap.payees).filter((a) => snap.payees[a] === 1);
  const patch = (i: number, p: Partial<Row>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...p } : r)));

  const readOne = async (file: File) => {
    try {
      const j = await readInvoice(file, approved);
      setResult(j);
      if (j.verdict === "draft" && j.draft) onDraft(j.draft);
    } catch (e) {
      setError(refusal(e));
    }
  };
  const readInto = async (file: File, i: number) => {
    patch(i, { state: "reading", error: undefined });
    try {
      const j = await readInvoice(file, approved);
      if (j.verdict === "draft" && j.draft) patch(i, { state: "ready", flags: j.flags, draft: j.draft });
      else patch(i, { state: "held", flags: j.flags });
    } catch (e) {
      patch(i, { state: "failed", error: refusal(e) });
    }
  };
  const choose = async (files: File[]) => {
    if (!files.length) return;
    setError(null); setResult(null);
    if (files.length > INVOICE_MAX) return setError(`That is ${files.length} files. Choose up to ${INVOICE_MAX} at a time`);
    const many = files.length > 1;
    setRows(many ? files.map(newRow) : []);
    onBatch(many);
    setBusy(true);
    if (many) await eachOf(files, 3, readInto);
    else await readOne(files[0]);
    setBusy(false);
  };
  const retry = async () => {
    setBusy(true);
    await eachOf(rows.flatMap((r, i) => (r.state === "failed" ? [i] : [])), 3, (i) => readInto(rows[i].file, i));
    setBusy(false);
  };

  const twins = rows.map((_, i) => duplicate(rows, i, snap.bills));
  const chosen = rows.flatMap((r, i) => (r.state === "ready" && (r.include ?? !twins[i]) ? [i] : []));
  const failed = rows.filter((r) => r.state === "failed").length;
  const add = async () => {
    setError(null);
    // Every chosen bill is checked before the first signature, so a batch never stops half way over a typo.
    const bills: { i: number; args: ReturnType<typeof toBill> }[] = [];
    for (const i of chosen)
      try {
        bills.push({ i, args: toBill(rows[i].draft) });
      } catch (e) {
        return setError(`${rows[i].file.name}: ${refusal(e)}`);
      }
    for (const [n, { i, args }] of bills.entries()) {
      setSigning(n + 1);
      if (!(await send(`Add bill ${n + 1} of ${bills.length}`, "add_bill", args))) {
        setSigning(null);
        return setError(`Stopped at ${rows[i].file.name}. ${n ? `The ${n} before it ${n > 1 ? "were" : "was"} added` : "Nothing was added"}; press the button to go on.`);
      }
      patch(i, { state: "added" });
    }
    setSigning(null);
    // Stay open while something still needs the owner's eye.
    if (rows.every((r, i) => r.state === "added" || chosen.includes(i))) onDone();
  };
  const locked = busy || signing !== null;
  const edit = (i: number, p: Partial<InvoiceDraft>) => patch(i, { draft: { ...rows[i].draft, ...p } });

  return (
    <div className="field">
      <span className="label">Read invoices (optional)</span>
      <input
        type="file"
        multiple
        accept=".pdf,.docx,.png,.jpg,.jpeg,.webp,.txt"
        disabled={locked}
        aria-label="Invoice files"
        onClick={(e) => (e.currentTarget.value = "")} // so the same file can be chosen again
        onChange={(e) => void choose([...(e.target.files ?? [])])}
      />
      <span className="hint" role="status">
        {busy
          ? rows.length
            ? `Claude is reading: ${rows.filter((r) => r.state !== "reading").length} of ${rows.length} done…`
            : "Claude is reading the invoice…"
          : `Up to ${INVOICE_MAX} at once: PDF, Word (.docx), photo or text. Claude reads each into a draft bill; you check every field before you sign.`}
      </span>
      {result?.verdict === "draft" && (
        <p className="muted small" role="status">
          Filled in from the invoice: {result.invoice.payee_name}, {result.draft?.amount} USDC.{result.flags.length ? ` Note: ${result.flags.join("; ")}.` : ""} Check the account against one you already trust.
        </p>
      )}
      {result?.verdict === "hold" && (
        <div className="error" role="alert">
          <strong>Held: Fisc will not draft this bill.</strong>
          <Flags of={result.flags} />
        </div>
      )}
      {rows.length > 0 && (
        <ul className="inv-list">
          {rows.map((r, i) => (
            <li key={i} className={`inv ${r.state}`}>
              <div className="inv-top">
                {r.state === "ready" ? (
                  <label>
                    <input type="checkbox" checked={chosen.includes(i)} disabled={locked} onChange={(e) => patch(i, { include: e.target.checked })} />
                    <span className="inv-name">{r.file.name}</span>
                  </label>
                ) : (
                  <span className="inv-name">{r.file.name}</span>
                )}
                <span className={`pill ${r.state === "added" ? "ok" : r.state === "held" || r.state === "failed" ? "warn" : "muted"}`}>
                  {{ reading: "Reading…", ready: "Check it", held: "Held", failed: "Not read", added: "Added" }[r.state]}
                </span>
              </div>
              {r.state === "failed" && <p className="small">{r.error}</p>}
              {r.state === "held" && (
                <div className="small">
                  Fisc will not draft this bill:
                  <Flags of={r.flags} />
                </div>
              )}
              {r.state === "added" && <p className="muted small">{r.draft.memo}, {r.draft.amount} USDC</p>}
              {r.state === "ready" && (
                <>
                  {twins[i] && <p className="small warn-text">Possible duplicate: {twins[i]}.</p>}
                  <div className="inv-grid">
                    <label>
                      Bill
                      <input value={r.draft.memo} disabled={locked} onChange={(e) => edit(i, { memo: e.target.value })} />
                    </label>
                    <label>
                      USDC
                      <input inputMode="decimal" value={r.draft.amount} disabled={locked} onChange={(e) => edit(i, { amount: e.target.value })} />
                    </label>
                    <label>
                      Due
                      <input type="date" value={/^\d{4}-\d{2}-\d{2}$/.test(r.draft.due) ? r.draft.due : ""} disabled={locked} onChange={(e) => edit(i, { due: e.target.value })} />
                    </label>
                    <label className="wide">
                      Payee account
                      <input className="mono-input" spellCheck={false} value={r.draft.payee} disabled={locked} onChange={(e) => edit(i, { payee: e.target.value })} />
                    </label>
                  </div>
                  <span className="hint">
                    {snap.payees[cleanAddress(r.draft.payee)] === 1 ? "Approved payee: Fisc asks you before its first payment, then pays it alone when due, inside your caps." : snap.payees[cleanAddress(r.draft.payee)] === 2 ? "Blocked payee: this bill will never be paid." : "Not approved yet: check this account. Fisc will bring this bill to you."}
                  </span>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      {rows.length > 0 && (
        <>
          {failed > 0 && !locked && (
            <button type="button" className="btn block" onClick={retry}>
              Try the {failed} unread again
            </button>
          )}
          <button type="button" className="btn primary lg block" onClick={add} disabled={locked || !chosen.length}>
            {signing !== null ? `Approve ${signing} in your wallet…` : chosen.length ? `${council ? "Propose" : "Add"} ${chosen.length} bill${chosen.length > 1 ? "s" : ""}` : "No bill chosen"}
          </button>
          <span className="hint">One signature per bill. Each is a one-time bill, paid up to 3 days before it is due.</span>
          <button type="button" className="link new" disabled={locked} onClick={() => { setRows([]); setError(null); onBatch(false); }}>
            Clear the list
          </button>
        </>
      )}
    </div>
  );
}

const Flags = ({ of }: { of: string[] }) => (
  <ul>
    {of.map((f) => (
      <li key={f}>{f}</li>
    ))}
  </ul>
);

// -------------------------------------------------------------------- payee

export function PayeePanel({ send, problem, onClose, council }: { send: Send; problem: string | null; onClose: () => void; council: boolean }) {
  const [payee, setPayee] = useState("");
  const { sign, waiting, failed } = useSigning(send, onClose);
  const [checked, setChecked] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    setError(null);
    await sign("Approve payee", "set_payee", { payee: cleanAddress(payee), status: 1 });
  };
  return (
    <Overlay onClose={onClose}>
      <section className="card panel form" role="dialog" aria-labelledby="payee-title">
        <div className="panel-top">
          <span className="panel-icon brass">
            <Shield />
          </span>
          <CloseButton onClose={onClose} />
        </div>
        <h1 className="serif" id="payee-title">
          Approve a payee
        </h1>
        <p className="lead">Fisc can then pay this account's listed bills without asking you, inside your caps and the cash buffer.</p>
        <label className="field">
          <span className="label">Stellar account</span>
          <input className="mono-input" value={payee} onChange={(e) => setPayee(e.target.value)} placeholder="G…" spellCheck={false} />
          <AddressCheck value={payee} />
          <span className="hint">Paste it from the supplier's invoice or a message you can trust, and compare every character.</span>
        </label>
        <label className="check-row">
          <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} /> I checked this account with the payee, not only against an email.
        </label>
        {(error || (failed && problem)) && <p className="error">{error ?? problem}</p>}
        <button className="btn primary lg block" onClick={save} disabled={waiting || !checked || !!accountProblem(payee)}>
          {waiting ? "Approve it in your wallet…" : council ? "Propose to the council" : "Approve payee"}
        </button>
      </section>
    </Overlay>
  );
}

// ----------------------------------------------------------------- withdraw

/** The owner takes cash out of the vault, to the wallet that signs. */
export function WithdrawPanel({ snap, to, send, problem, onClose }: { snap: Snapshot; to: string; send: Send; problem: string | null; onClose: () => void }) {
  const [amount, setAmount] = useState("");
  const { sign, waiting, failed } = useSigning(send, onClose);
  const [error, setError] = useState<string | null>(null);
  const left = snap.balance - snap.dueSoon;
  const save = async () => {
    setError(null);
    try {
      const units = toUnits(amount);
      if (units > snap.balance) throw new Error(`The vault holds ${fmt(snap.balance)} in cash${snap.positions.some(([, a]) => a > 0n) ? "; bring savings back first for more" : ""}`);
      await sign("Withdraw", "withdraw", { to, amount: units });
    } catch (e) {
      setError(refusal(e));
    }
  };
  return (
    <Overlay onClose={onClose}>
      <section className="card panel form" role="dialog" aria-labelledby="wd-title">
        <div className="panel-top">
          <span className="panel-icon brass">
            <Wallet />
          </span>
          <CloseButton onClose={onClose} />
        </div>
        <h1 className="serif" id="wd-title">
          Withdraw {tokenName(snap.token)}
        </h1>
        <p className="lead">
          From this company to the wallet you signed in with, <span className="mono">{short(to)}</span>. Only the owner can do this; Fisc's agent never can.
        </p>
        <Money label="Amount" value={amount} onChange={setAmount} hint={`${fmt(snap.balance)} in the vault${snap.dueSoon > 0n ? `, ${fmt(left > 0n ? left : 0n)} after the next 14 days of bills` : ""}`} />
        {(error || (failed && problem)) && <p className="error">{error ?? problem}</p>}
        <button className="btn primary lg block" onClick={save} disabled={waiting || !amount}>
          {waiting ? "Approve it in your wallet…" : "Withdraw to my wallet"}
        </button>
      </section>
    </Overlay>
  );
}

// ------------------------------------------------------------------ deposit

const TOKENS = {
  bills: { token: CIRCLE_USDC, label: "Circle USDC", use: "for bills", get: <a href="https://faucet.circle.com" target="_blank" rel="noreferrer">Get some</a> },
  savings: { token: BLEND_USDC, label: "Blend USDC", use: "for savings", get: <a href="https://testnet.blend.capital" target="_blank" rel="noreferrer">Get some</a> },
} as const;

/**
 * Deposit from the wallet: Circle USDC for bills, Blend USDC for savings, either or both.
 * Each goes to its own vault. The first Blend deposit opens the company's savings vault.
 */
export function DepositPanel(props: { name: string; vaults: { bills?: string; savings?: string }; signer?: Signer; onOpenSavings?: (onStep: (s: "vault" | "name") => void) => Promise<string>; onClose: () => void; onDone: () => Promise<void> }) {
  const { signer, vaults } = props;
  const [balances, setBalances] = useState<Partial<Record<CompanyKind, bigint>>>({});
  const [amounts, setAmounts] = useState<Record<CompanyKind, string>>({ bills: "", savings: "" });
  const [step, setStep] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ text: string; hash: string }[]>([]);
  const [opened, setOpened] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const kinds = (["bills", "savings"] as const).filter((k) => vaults[k] || (k === "savings" && props.onOpenSavings));
  const readBalances = async () => {
    if (!signer) return;
    const [bills, savings] = await Promise.all([tokenBalance(CIRCLE_USDC, signer.address), tokenBalance(BLEND_USDC, signer.address)]);
    setBalances({ bills, savings });
  };
  useEffect(() => {
    void readBalances();
  }, [signer]); // eslint-disable-line react-hooks/exhaustive-deps
  const chosen = kinds.filter((k) => amounts[k].trim());
  const opens = chosen.includes("savings") && !vaults.savings;
  const signatures = chosen.length + (opens ? 2 : 0);

  const send = async () => {
    if (!signer) return;
    setError(null);
    setDone([]);
    try {
      // Check every amount before the first signature.
      const units = chosen.map((k) => {
        const u = toUnits(amounts[k]);
        const has = balances[k];
        if (has !== undefined && u > has) throw new Error(`Your wallet holds only ${fmt(has)} ${TOKENS[k].label}`);
        return u;
      });
      for (const [i, k] of chosen.entries()) {
        let vault = vaults[k];
        if (!vault) {
          vault = await props.onOpenSavings!((s) => setStep(s === "vault" ? "Approve the new savings vault in your wallet…" : "Approve its name in your wallet…"));
          setOpened(true);
        }
        setStep(`Approve the ${TOKENS[k].label} deposit in your wallet…`);
        const hash = await deposit(signer, TOKENS[k].token, vault, units[i]);
        setDone((d) => [...d, { text: `${fmt(units[i])} ${TOKENS[k].label}`, hash }]);
        setAmounts((a) => ({ ...a, [k]: "" })); // so a retry after a failure never sends it twice
      }
    } catch (e) {
      setError(refusal(e));
    } finally {
      setStep(null);
      void readBalances();
      void props.onDone();
    }
  };
  return (
    <Overlay onClose={props.onClose}>
      <section className="card panel form" role="dialog" aria-labelledby="dep-title">
        <div className="panel-top">
          <span className="panel-icon brass">
            <Wallet />
          </span>
          <CloseButton onClose={props.onClose} />
        </div>
        <h1 className="serif" id="dep-title">
          Deposit USDC
        </h1>
        <p className="lead">
          From your wallet to {props.name}.{kinds.length > 1 ? " Fill in one or both." : ""} Only the owner can take it out.
        </p>
        {signer ? (
          <>
            {kinds.map((k) => (
              <label className="field" key={k}>
                <span className="label">
                  {TOKENS[k].label} <span className="muted">{TOKENS[k].use}{kinds.length > 1 ? " (optional)" : ""}</span>
                </span>
                <span className="input-group">
                  <input className="num" inputMode="decimal" aria-label={`${TOKENS[k].label} amount`} placeholder="0.00" disabled={!!step} value={amounts[k]} onChange={(e) => { setAmounts({ ...amounts, [k]: e.target.value }); setError(null); }} />
                  <span className="suffix">USDC</span>
                </span>
                <span className="hint">
                  {balances[k] === undefined ? "Reading your balance…" : `Your wallet holds ${fmt(balances[k])}`}. {TOKENS[k].get}
                </span>
              </label>
            ))}
            {opens && <p className="muted small">This is {props.name}'s first savings deposit, so your wallet also asks you to create its savings vault and sign its name.</p>}
            {error && <p className="error">{error}</p>}
            {done.map((d) => (
              <p className="muted small" key={d.hash}>
                Deposited {d.text}:{" "}
                <a className="mono" href={txUrl(d.hash)} target="_blank" rel="noreferrer">
                  {d.hash.slice(0, 10)}…
                </a>
              </p>
            ))}
            {opened && !step && !error && <p className="small">Next: open Savings and choose Turn on lending, so Fisc can propose lending it.</p>}
            <button className="btn primary lg block" onClick={send} disabled={!!step || !chosen.length}>
              {step ?? (signatures > 1 ? `Deposit from my wallet (${signatures} signatures)` : "Deposit from my wallet")}
            </button>
          </>
        ) : (
          <p className="muted small">Connect a wallet to deposit from it.</p>
        )}
        <details className="small" style={{ marginTop: 12 }}>
          <summary className="muted">Send from another wallet instead</summary>
          {(["bills", "savings"] as const).filter((k) => vaults[k]).map((k) => (
            <label className="field" key={k} style={{ marginTop: 12 }}>
              <span className="label">Only {TOKENS[k].label} to this address</span>
              <span className="input-group">
                <input className="mono-input" readOnly value={vaults[k]} />
                <button type="button" className="suffix link-btn" onClick={() => navigator.clipboard?.writeText(vaults[k]!).then(() => setCopied(k))}>
                  {copied === k ? "Copied" : "Copy"}
                </button>
              </span>
              <span className="hint">Any other token sent here would be stuck.</span>
            </label>
          ))}
        </details>
      </section>
    </Overlay>
  );
}
