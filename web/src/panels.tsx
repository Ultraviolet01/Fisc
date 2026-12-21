// Overlay panels: connecting, creating a company's vault, and the owner's edits.

import { useEffect, useState } from "react";
import deployment from "../../deployments/testnet.json";
import { connectFreighter, createVault, demoSigner, deposit, tokenBalance, txUrl, type Policy, type Signer, type Snapshot } from "./chain";
import { Ledger, Shield, Wallet, X } from "./icons";
import { fmt, refusal, short, toUnits } from "./model";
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

const isAccount = (a: string) => /^G[A-Z2-7]{55}$/.test(a.trim());

// ------------------------------------------------------------------ connect

export function ConnectPanel({ onSigner, onLookAround }: { onSigner: (s: Signer) => void; onLookAround: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [showKey, setShowKey] = useState(false);
  const [secret, setSecret] = useState("");
  return (
    <Overlay>
      <section className="card panel center" role="dialog" aria-labelledby="connect-title">
        <span className="wordmark">FISC</span>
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
        ) : (
          <button className="link new" onClick={() => setShowKey(true)}>
            Use a testnet secret key instead
          </button>
        )}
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
      </section>
    </Overlay>
  );
}

// ------------------------------------------------------------ create company

export function CreatePanel(props: { signer: Signer; first: boolean; onClose?: () => void; onCreated: (vault: string, name: string) => void; onDemo: () => void }) {
  const [company, setCompany] = useState("");
  const [perPayment, setPerPayment] = useState("1000");
  const [perDay, setPerDay] = useState("2500");
  const [buffer, setBuffer] = useState("500");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tx, setTx] = useState<string | null>(null);
  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const policy: Policy = { per_payment_cap: toUnits(perPayment), daily_cap: toUnits(perDay), cash_buffer: toUnits(buffer) };
      if (policy.daily_cap < policy.per_payment_cap) throw new Error("The 24-hour budget must be at least the per-payment cap");
      const { vault, hash } = await createVault(props.signer, {
        wasmHash: deployment.wasm_hash,
        owner: props.signer.address,
        agent: deployment.agent,
        agentDays: 90,
        token: deployment.token,
        policy,
      });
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
          <span className="wordmark small">FISC</span>
          <span className="muted small">
            Signed in as <span className="mono ink">{short(props.signer.address)}</span>
          </span>
          <CloseButton onClose={props.onClose} />
        </div>
        <h1 className="serif" id="create-title">
          {props.first ? "Name your first company" : "Add a company"}
        </h1>
        <p className="lead">Each company gets its own Fisc vault on Stellar testnet, owned by your wallet. You set the limits now; bills and payees come next.</p>
        <label className="field">
          <span className="label">Company name</span>
          <input value={company} onChange={(e) => setCompany(e.target.value)} placeholder="Acme Labs" autoFocus />
          <span className="hint">Kept in this browser only. The vault itself is known by its contract address.</span>
        </label>
        <div className="two">
          <Money label="Per payment" value={perPayment} onChange={setPerPayment} />
          <Money label="Per 24 hours" value={perDay} onChange={setPerDay} />
        </div>
        <Money label="Cash buffer" value={buffer} onChange={setBuffer} hint="Fisc never pays if the vault would hold less than this." />

        <div className="facts">
          <div>
            <span>Fisc's agent</span>
            <span>
              Pays listed bills inside your limits, proposes the rest. Key valid 90 days: <span className="mono">{short(deployment.agent)}</span>
            </span>
          </div>
          <div>
            <span>Currency</span>
            <span>USDC on Stellar testnet (the Blend pool's USDC, so savings can earn)</span>
          </div>
          <div>
            <span>Code</span>
            <span>
              The Fisc vault code already uploaded to testnet: <span className="mono">{deployment.wasm_hash.slice(0, 12)}…</span>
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
        <p className="muted tiny centered">Your wallet asks you to approve one transaction. Your account needs testnet XLM for the fee.</p>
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

type Send = (label: string, method: string, args?: Record<string, unknown>) => Promise<boolean>;

export function LimitsPanel({ snap, send, onClose, council }: { snap: Snapshot; send: Send; onClose: () => void; council: boolean }) {
  const [perPayment, setPerPayment] = useState(fmt(snap.policy.per_payment_cap).replace(/,/g, ""));
  const [perDay, setPerDay] = useState(fmt(snap.policy.daily_cap).replace(/,/g, ""));
  const [buffer, setBuffer] = useState(fmt(snap.policy.cash_buffer).replace(/,/g, ""));
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    setError(null);
    try {
      const policy = { per_payment_cap: toUnits(perPayment), daily_cap: toUnits(perDay), cash_buffer: toUnits(buffer) };
      if (policy.daily_cap < policy.per_payment_cap) throw new Error("The 24-hour budget must be at least the per-payment cap");
      if (await send("Change limits", "set_policy", { policy })) onClose();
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
          Set your limits
        </h1>
        <p className="lead">Fisc pays alone only listed bills to approved payees, and only up to these amounts. Anything else waits for you.</p>
        <div className="two">
          <Money label="Per payment" value={perPayment} onChange={setPerPayment} />
          <Money label="Per 24 hours" value={perDay} onChange={setPerDay} />
        </div>
        <Money label="Cash buffer" value={buffer} onChange={setBuffer} hint="Fisc never pays if the vault would hold less than this, and never lends it." />
        {error && <p className="error">{error}</p>}
        <button className="btn primary lg block" onClick={save}>
          {council ? "Propose to the council" : "Save limits"}
        </button>
        <p className="muted tiny centered">{council ? "Runs once enough council members approve it under Rules" : "Signed with your wallet and enforced by the vault contract"}</p>
      </section>
    </Overlay>
  );
}

// --------------------------------------------------------------------- bill

export function BillPanel({ snap, send, onClose, council }: { snap: Snapshot; send: Send; onClose: () => void; council: boolean }) {
  const known = Object.keys(snap.payees);
  const [f, setF] = useState({ memo: "", payee: "", amount: "", due: new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10), every: "0" });
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    setError(null);
    try {
      if (!f.memo.trim()) throw new Error("Name the bill");
      if (!isAccount(f.payee)) throw new Error("The payee must be a Stellar account (G…)");
      const amount = toUnits(f.amount);
      const due = BigInt(Math.floor(new Date(`${f.due}T00:00:00`).getTime() / 1000));
      if (await send("Add bill", "add_bill", { payee: f.payee.trim(), amount, period: BigInt(Number(f.every) * 86400), first_due: due, memo: f.memo.trim() })) onClose();
    } catch (e) {
      setError(refusal(e));
    }
  };
  const status = snap.payees[f.payee.trim()];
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
        <label className="field">
          <span className="label">Bill</span>
          <input value={f.memo} onChange={(e) => setF({ ...f, memo: e.target.value })} placeholder="Northwind Hosting, January" />
        </label>
        <label className="field">
          <span className="label">Payee account</span>
          <input className="mono-input" list="known-payees" value={f.payee} onChange={(e) => setF({ ...f, payee: e.target.value })} placeholder="G…" spellCheck={false} />
          <datalist id="known-payees">
            {known.map((a) => (
              <option key={a} value={a}>
                {who(a)}
              </option>
            ))}
          </datalist>
          <span className="hint">
            {status === 1 ? "Approved payee: Fisc pays this alone when due, inside your caps." : status === 2 ? "Blocked payee: this bill will never be paid." : "Not approved yet: Fisc will bring this bill to you."}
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
        {error && <p className="error">{error}</p>}
        <button className="btn primary lg block" onClick={save}>
          {council ? "Propose to the council" : "Add bill"}
        </button>
        <p className="muted tiny centered">Fisc pays it up to 3 days before it is due</p>
      </section>
    </Overlay>
  );
}

// -------------------------------------------------------------------- payee

export function PayeePanel({ send, onClose, council }: { send: Send; onClose: () => void; council: boolean }) {
  const [payee, setPayee] = useState("");
  const [checked, setChecked] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    setError(null);
    if (!isAccount(payee)) return setError("The payee must be a Stellar account (G…)");
    if (await send("Approve payee", "set_payee", { payee: payee.trim(), status: 1 })) onClose();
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
          <span className="hint">Paste it from the supplier's invoice or a message you can trust, and compare every character.</span>
        </label>
        <label className="check-row">
          <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} /> I checked this account with the payee, not only against an email.
        </label>
        {error && <p className="error">{error}</p>}
        <button className="btn primary lg block" onClick={save} disabled={!checked}>
          {council ? "Propose to the council" : "Approve payee"}
        </button>
      </section>
    </Overlay>
  );
}

// ------------------------------------------------------------------ deposit

export function DepositPanel({ vaultId, token, signer, onClose, onDone }: { vaultId: string; token: string; signer?: Signer; onClose: () => void; onDone: () => Promise<void> }) {
  const [balance, setBalance] = useState<bigint | null>(null);
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tx, setTx] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (signer) tokenBalance(token, signer.address).then(setBalance);
  }, [signer, token]);
  const send = async () => {
    if (!signer) return;
    setBusy(true);
    setError(null);
    try {
      const units = toUnits(amount);
      if (balance !== null && units > balance) throw new Error(`Your wallet holds only ${fmt(balance)} USDC`);
      const hash = await deposit(signer, token, vaultId, units);
      setTx(hash);
      await onDone();
      setBalance(await tokenBalance(token, signer.address));
    } catch (e) {
      setError(refusal(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Overlay onClose={onClose}>
      <section className="card panel form" role="dialog" aria-labelledby="dep-title">
        <div className="panel-top">
          <span className="panel-icon brass">
            <Wallet />
          </span>
          <CloseButton onClose={onClose} />
        </div>
        <h1 className="serif" id="dep-title">
          Deposit USDC
        </h1>
        <p className="lead">Send the vault's USDC on Stellar testnet to the vault's contract address. Anyone can deposit; only the owner can take it out.</p>
        <label className="field">
          <span className="label">Vault address</span>
          <span className="input-group">
            <input className="mono-input" readOnly value={vaultId} />
            <button className="suffix link-btn" onClick={() => navigator.clipboard?.writeText(vaultId).then(() => setCopied(true))}>
              {copied ? "Copied" : "Copy"}
            </button>
          </span>
          <span className="hint">
            Token <span className="mono">{short(token)}</span>, the Blend testnet pool's USDC.
          </span>
        </label>
        {signer ? (
          <>
            <Money label="Amount" value={amount} onChange={setAmount} hint={balance === null ? "Reading your balance…" : `Your wallet holds ${fmt(balance)} USDC`} />
            {error && <p className="error">{error}</p>}
            {tx && (
              <p className="muted small">
                Deposited:{" "}
                <a className="mono" href={txUrl(tx)} target="_blank" rel="noreferrer">
                  {tx.slice(0, 10)}…
                </a>
              </p>
            )}
            <button className="btn primary lg block" onClick={send} disabled={busy || !amount}>
              {busy ? "Approve in your wallet" : "Deposit from my wallet"}
            </button>
          </>
        ) : (
          <p className="muted small">Connect a wallet to deposit from it.</p>
        )}
      </section>
    </Overlay>
  );
}
