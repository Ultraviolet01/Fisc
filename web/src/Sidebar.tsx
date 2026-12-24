import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Company } from "./companies";
import { Check, ChevronsUpDown, Grid, Inbox, List, Pause, Play, Plus, Sliders, Users, Wallet } from "./icons";
import { short } from "./model";
import { ThemeToggle } from "./site";

export type Page = "overview" | "approvals" | "activity" | "payees" | "rules" | "wallets";
export type FiscState = "running" | "paused" | "off";

const NAV: { page: Page; label: string; Icon: typeof Grid }[] = [
  { page: "overview", label: "Overview", Icon: Grid },
  { page: "approvals", label: "Approvals", Icon: Inbox },
  { page: "activity", label: "Activity", Icon: List },
  { page: "payees", label: "Payees", Icon: Users },
  { page: "rules", label: "Rules", Icon: Sliders },
  { page: "wallets", label: "Wallets", Icon: Wallet },
];

const STATUS: Record<FiscState, { title: string; note: string; dot: string }> = {
  running: { title: "Fisc is running", note: "Paying listed bills inside your limits", dot: "live" },
  paused: { title: "Payments are paused", note: "Nothing leaves the vault until you resume", dot: "stop" },
  off: { title: "Fisc's agent key expired", note: "Renew it under Rules to let it pay again", dot: "stop" },
};

export function Sidebar(props: {
  companies: Company[];
  /** The demo company's vault, listed apart; unset for someone on its council. */
  demo?: string;
  selected: string | null;
  page: Page;
  pendingCount: number;
  status: FiscState | null;
  canAct: boolean;
  busy: boolean;
  onSelect: (vault: string) => void;
  onAdd?: () => void;
  onPage: (page: Page) => void;
  onPauseToggle: () => void;
  accountId: string | null;
  onSignOut?: () => void;
  /** The selected vault's owner, as the vault records it. */
  owner?: string | null;
}) {
  // The highlight behind the active tab slides to the tab you pick.
  const navRef = useRef<HTMLElement>(null);
  const [ind, setInd] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  useLayoutEffect(() => {
    const place = () => {
      const nav = navRef.current;
      const el = nav?.querySelector<HTMLButtonElement>("button.active");
      if (!nav || !el) return setInd(null);
      setInd({ x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight });
      if (nav.scrollWidth > nav.clientWidth) nav.scrollTo({ left: el.offsetLeft - nav.clientWidth / 2 + el.offsetWidth / 2, behavior: "smooth" });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [props.page, props.selected, props.pendingCount]);

  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  const current = props.companies.find((c) => c.vault === props.selected) ?? null;
  const mine = props.companies.filter((c) => c.vault !== props.demo);
  const demo = props.companies.filter((c) => c.vault === props.demo);
  const option = (c: Company) => (
    <button
      key={c.vault}
      role="option"
      aria-selected={c.vault === props.selected}
      className={`opt ${c.vault === props.selected ? "on" : ""}`}
      onClick={() => {
        props.onSelect(c.vault);
        setOpen(false);
      }}
    >
      <span className="mark">{c.name.charAt(0).toUpperCase()}</span>
      <span className="txt">
        <b>{c.name}</b>
        <span className="mono">{short(c.vault)}</span>
      </span>
      {c.vault === props.selected && <Check className="teal" />}
    </button>
  );
  const status = props.status ? STATUS[props.status] : null;

  return (
    <aside className="sidebar">
      <a className="wordmark" href="/" aria-label="Fisc home">
        FISC
      </a>

      <div className="switch" ref={ref}>
        <button className={`company-card ${open ? "open" : ""}`} onClick={() => setOpen((o) => !o)} aria-haspopup="listbox" aria-expanded={open}>
          <span className="who">
            <span className="name-row">
              <span className="name">{current ? current.name : "No company yet"}</span>
              <span className="tag">Testnet</span>
            </span>
            <span className="mono">{current ? short(current.vault) : "Create one to start"}</span>
            {current && props.owner ? (
              <span className="tiny muted">
                Owner: <span className="mono">{short(props.owner)}</span>
              </span>
            ) : null}
          </span>
          <ChevronsUpDown className="faint" size={16} />
        </button>

        {open && (
          <div className="switcher" role="listbox">
            {mine.length > 0 && <div className="switcher-label">Your companies</div>}
            {mine.map(option)}
            {demo.length > 0 && <div className="switcher-label">Demo company, view only</div>}
            {demo.map(option)}
            {props.onAdd && (
              <>
                <div className="divider" />
                <button
                  className="opt add"
                  onClick={() => {
                    setOpen(false);
                    props.onAdd!();
                  }}
                >
                  <span className="mark">
                    <Plus size={16} />
                  </span>
                  Add company
                </button>
              </>
            )}
            <div className="divider" />
            <div className="account-row">
              <span className="muted tiny">
                {props.accountId ? (
                  <>
                    Signed in as <span className="mono ink">{short(props.accountId)}</span>
                  </>
                ) : (
                  "Viewing read-only"
                )}
              </span>
              {props.onSignOut && (
                <button className="link-btn" onClick={props.onSignOut}>
                  {props.accountId ? "Sign out" : "Connect"}
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      <nav className="nav" ref={navRef}>
        {ind && <span className="nav-ind" aria-hidden="true" style={{ transform: `translate(${ind.x}px, ${ind.y}px)`, width: ind.w, height: ind.h }} />}
        {NAV.map(({ page, label, Icon }) => (
          <button key={page} className={props.page === page ? "active" : ""} onClick={() => props.onPage(page)} disabled={!current}>
            <Icon />
            {label}
            {page === "approvals" && props.pendingCount > 0 && <span className="count">{props.pendingCount}</span>}
          </button>
        ))}
      </nav>

      {status && (
        <div className="status-box">
          <div className="row">
            <span className={`dot ${status.dot}`} />
            {status.title}
          </div>
          <p>{status.note}</p>
          {props.canAct && props.status !== "off" && (
            <button className="btn" onClick={props.onPauseToggle} disabled={props.busy}>
              {props.status === "paused" ? <Play size={14} /> : <Pause size={14} />}
              {props.status === "paused" ? "Resume payments" : "Pause all payments"}
            </button>
          )}
        </div>
      )}
      <div className="theme-row">
        <span className="muted tiny">Appearance</span>
        <ThemeToggle />
      </div>
    </aside>
  );
}
