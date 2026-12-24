// The app: connect, name your first company (creates its vault), then the
// sidebar and pages. On a council-owned vault a member's change is filed as a
// council proposal.

import { useCallback, useEffect, useRef, useState } from "react";
import { groupCompanies, groupOf } from "./pairs";
import { openSavings } from "./open";
import { BLEND_USDC, onlySaves, waitingLend } from "./savings";
import { Sections } from "./Sections";
import deployment from "../../deployments/testnet.json";
import { act, companiesOf, companyNameOf, councilSnapshot, history, payeesSetBy, proposeToCouncil, snapshot, txUrl, vaultToken, type CouncilSnapshot, type Signer, type Snapshot, type VaultEvent } from "./chain";
import { companiesFor, DEMO, saveCompany, type Company } from "./companies";
import { vaultCall, vaultCallArgs } from "./councilActions";
import { refusal, roleOf, short } from "./model";
import { knownPayees, rememberPayees } from "./payees";
import { Activity, Approvals, Overview, Payees, Rules, Wallets, type PageProps } from "./pages";
import { proposalStatus } from "./pages/shared";
import { BillPanel, ConnectPanel, CreatePanel, DepositPanel, LimitsPanel, PayeePanel, WithdrawPanel } from "./panels";
import { Sidebar, type FiscState, type Page } from "./Sidebar";

type Panel = "add" | "savings" | "withdraw" | "limits" | "bill" | "payee" | "deposit" | null;
type Toast = { ok: boolean; text: string; hash?: string };

// `?vault=C…` opens one vault directly, read-only until you connect.
const linked = new URLSearchParams(window.location.search).get("vault");

export function App() {
  const [signer, setSigner] = useState<Signer | undefined>();
  const [viewing, setViewing] = useState(Boolean(linked));
  const [companies, setCompanies] = useState<Company[]>(() => companiesFor(null));
  const [selected, setSelected] = useState<string | null>(linked ?? null);
  const [page, setPage] = useState<Page>("overview");
  const [panel, setPanel] = useState<Panel>(null);
  const [snap, setSnap] = useState<Snapshot>();
  const [council, setCouncil] = useState<CouncilSnapshot>();
  const [events, setEvents] = useState<VaultEvent[] | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [signed, setSigned] = useState(false);
  const loads = useRef(0), calls = useRef(0);
  const [toast, setToast] = useState<Toast | null>(null);
  const [tokens, setTokens] = useState<Record<string, string>>({});
  const seen = useRef<Record<string, Snapshot>>({}); // the last read of each vault, shown at once when you switch section
  const [partner, setPartner] = useState<Snapshot>();
  const readPartner = useRef<(() => Promise<void>) | undefined>(undefined);

  // Which token each company holds, to show a company's bills and savings vaults as one.
  useEffect(() => {
    for (const c of companies) if (!tokens[c.vault]) vaultToken(c.vault).then((t) => setTokens((m) => ({ ...m, [c.vault]: t }))).catch(() => {});
  }, [companies]); // eslint-disable-line react-hooks/exhaustive-deps
  const groups = groupCompanies(companies, tokens);
  const group = groupOf(groups, selected);
  const partnerId = group?.savings ? (selected === group.main.vault ? group.savings.vault : group.main.vault) : undefined;

  // The companies this account knows, then the demo company.
  useEffect(() => {
    const list = companiesFor(signer?.address ?? null);
    if (linked && !list.some((c) => c.vault === linked)) list.unshift({ vault: linked, name: `Vault ${short(linked)}` });
    setCompanies(list);
    // Add the companies this wallet registered on chain, so a new device lists them too.
    if (signer) {
      companiesOf((deployment as { profile?: string }).profile, signer.address).then((onChain) => {
        const fresh = onChain.filter((c) => !list.some((x) => x.vault === c.vault));
        if (!fresh.length) return;
        for (const c of fresh) saveCompany(signer.address, c);
        setCompanies((cs) => [...fresh, ...cs.filter((x) => !fresh.some((c) => c.vault === x.vault))]);
        setSelected((cur) => (cur && cur !== deployment.vault ? cur : (fresh.find((c) => !/ savings$/i.test(c.name)) ?? fresh[0]).vault));
      }).catch(() => {});
    }
    // A wallet that just connected opens its own first company, not the demo the page showed before.
    const first = (list.find((c) => c.vault !== DEMO.vault && !/ savings$/i.test(c.name)) ?? list[0])?.vault ?? null; // bills before savings
    setSelected((cur) => (linked ? linked : signer ? first : cur && list.some((c) => c.vault === cur) ? cur : (list[0]?.vault ?? null)));
  }, [signer]);

  const load = useCallback(async () => {
    if (!selected) return;
    const mine = ++loads.current;
    try {
      const v = await snapshot(selected, knownPayees(selected));
      if (mine !== loads.current) return; // a newer read is on its way
      seen.current[selected] = v;
      setSnap(v);
      // The on-chain name, if the owners set one, wins over this browser's.
      companyNameOf((deployment as { profile?: string }).profile, selected).then((n) => {
        if (n) setCompanies((cs) => cs.map((c) => (c.vault === selected && c.name !== n ? { ...c, name: n } : c)));
      });
      setCouncil(v.owner.startsWith("C") ? await councilSnapshot(v.owner).catch(() => undefined) : undefined);
      setLoadErr(null);
    } catch (e) {
      if (mine === loads.current) setLoadErr(refusal(e));
    }
  }, [selected]);

  const loadEvents = useCallback(async () => {
    if (!selected) return;
    const start = selected === deployment.vault ? deployment.start_ledger : undefined;
    const ev = await history(selected, start).catch(() => []);
    setEvents(ev);
    if (rememberPayees(selected, ev.filter((e) => e.kind === "payee").map((e) => String(e.topic[1])))) await load();
  }, [selected, load]);

  // Payees approved before the network's event window, from the owner's own transactions.
  const owner = snap?.owner;
  useEffect(() => {
    if (!selected || !owner) return;
    payeesSetBy(owner, selected)
      .then(async (a) => {
        if (rememberPayees(selected, a)) await load();
      })
      .catch(() => {});
  }, [selected, owner, load]);

  useEffect(() => {
    setSnap(seen.current[selected ?? ""]);
    setCouncil(undefined);
    setEvents(null);
    load();
    loadEvents();
    const t = setInterval(load, 20_000);
    return () => clearInterval(t);
  }, [load, loadEvents]);

  // The other section of the same company, for the totals and what needs you there.
  useEffect(() => {
    setPartner(partnerId ? seen.current[partnerId] : undefined);
    readPartner.current = undefined;
    if (!partnerId) return;
    let live = true;
    const read = () =>
      snapshot(partnerId, knownPayees(partnerId))
        .then((v) => {
          seen.current[partnerId] = v;
          if (live) setPartner(v);
        })
        .catch(() => {});
    readPartner.current = read;
    void read();
    const t = setInterval(read, 20_000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [partnerId]);

  const reload = async () => {
    await load();
    await loadEvents();
  };

  const role = snap ? roleOf(signer?.address, snap, council?.members) : "viewer";
  const canAct = role === "owner" || (role === "member" && !!council);

  /** Sign a call as yourself; `__propose` files a council proposal. */
  const call: PageProps["call"] = async (label, contractId, method, args = {}, onSigned) => {
    if (!signer) {
      setToast({ ok: false, text: "Connect a wallet to sign." });
      return false;
    }
    const mine = ++calls.current;
    const free = () => {
      if (mine === calls.current) setBusy(null);
    };
    setBusy(label);
    setSigned(false);
    setToast(null);
    // Tells a panel to close as soon as the wallet has signed, without waiting for the network.
    const by: Signer = {
      ...signer,
      signTransaction: async (...a) => {
        const r = await signer.signTransaction(...a);
        if (r.signedTxXdr) {
          setSigned(true);
          onSigned?.();
        }
        return r;
      },
    };
    try {
      const hash =
        method === "__propose"
          ? await proposeToCouncil(contractId, by, args.action as never, String(args.memo))
          : await act(contractId, by, method, args);
      setToast({
        ok: true,
        text: method === "__propose" ? `Filed with the council: ${String(args.memo)}. It runs once ${council?.threshold ?? 2} members approve it under Rules.` : `${label}: done.`,
        hash,
      });
      if ((method === "set_payee" || method === "block_payee") && args.payee) rememberPayees(contractId, [String(args.payee)]);
      // The change is made: show the new figures when they arrive, without holding up the next step.
      void load().finally(free);
      void loadEvents();
      return true;
    } catch (e) {
      setToast({ ok: false, text: `${label}: ${refusal(e)}` });
      free();
      return false;
    }
  };

  /** An owner change on the vault: signed directly by the owner, or filed with the council by a member. */
  const send: PageProps["send"] = async (label, method, args = {}, onSigned) => {
    if (!selected || !snap) return false;
    if (role === "member" && council) {
      const raw = vaultCallArgs(method, args, council.id);
      if (!raw) {
        setToast({ ok: false, text: `${label}: the council cannot file this change.` });
        return false;
      }
      return call(label, council.id, "__propose", { action: vaultCall(selected, method, raw), memo: label }, onSigned);
    }
    return call(label, selected, method, args, onSigned);
  };

  const status: FiscState | null = snap ? (snap.paused ? "paused" : Number(snap.agentExpires) * 1000 < Date.now() ? "off" : "running") : null;
  const waitingIn = (s?: Snapshot) => (s ? s.proposals.filter((x) => proposalStatus(x) === "Open").length + (waitingLend(s.investment) ? 1 : 0) : 0);
  const pending = waitingIn(snap);
  const togglePause = () => (snap?.paused ? send("Resume payments", "unpause") : send("Pause all payments", "pause", { caller: role === "guardian" ? snap?.guardian : snap?.owner }));
  const problem = toast && !toast.ok ? toast.text : null; // shown inside an open panel, which covers the page
  const signOut = () => {
    setSigner(undefined);
    setViewing(false);
    setPage("overview");
  };

  // Before the dashboard is usable, a panel sits over it, blurred: connect a wallet, or, once
  // connected with no company of their own and no seat on the demo council, name the first one.
  const own = signer ? companies.filter((c) => c.vault !== DEMO.vault) : [];
  const demoMember = signer && Object.values((deployment as { council_members?: Record<string, string> }).council_members ?? {}).includes(signer.address);
  const gate = viewing ? null : !signer ? "connect" : own.length === 0 && !demoMember && !linked ? "first" : null;

  const name = group?.savings ? group.name : (companies.find((c) => c.vault === selected)?.name ?? "This company");
  const pageProps: PageProps | null =
    selected && snap
      ? {
          vaultId: selected,
          name,
          snap,
          council,
          events,
          role,
          canAct,
          signer,
          busy,
          send,
          call,
          reload,
          go: setPage,
          onSetLimits: () => setPanel("limits"),
          onAddBill: () => setPanel("bill"),
          onAddPayee: () => setPanel("payee"),
          onDeposit: () => setPanel("deposit"),
          onWithdraw: role === "owner" ? () => setPanel("withdraw") : undefined,
          partner,
          onOpenPartner: partnerId
            ? () => {
                setSelected(partnerId);
                window.scrollTo({ top: 0 });
              }
            : undefined,
          onAddSavings: signer && !group?.savings ? () => setPanel("savings") : undefined,
          onPauseToggle: togglePause,
          onSignOut: signOut,
        }
      : null;
  const saves = !!snap && onlySaves(snap);
  const shown = saves && page === "payees" ? "overview" : page; // savings pay no one
  const PageView = { overview: Overview, approvals: Approvals, activity: Activity, payees: Payees, rules: Rules, wallets: Wallets }[shown];

  return (
    <>
      <div className={`app ${gate ? "behind gated" : panel ? "behind" : ""}`} inert={!!gate}>
        <Sidebar
          groups={own.length && !demoMember && selected !== DEMO.vault ? groups.filter((g) => g.main.vault !== DEMO.vault) : groups}
          savings={!!group?.savings && selected === group.savings.vault}
          demo={demoMember ? undefined : DEMO.vault}
          selected={selected}
          page={shown}
          hidePayees={saves}
          pendingCount={pending}
          status={status}
          canAct={canAct || role === "guardian"}
          busy={!!busy}
          accountId={signer?.address ?? null}
          owner={snap?.owner ?? null}
          onSignOut={signOut}
          onSelect={(v) => {
            setSelected(v);
            setPage("overview");
          }}
          onAdd={signer ? () => setPanel("add") : undefined}
          onPage={setPage}
          onPauseToggle={togglePause}
        />
        <main className="main">
          {!signer && !gate && (
            <div className="banner">
              Viewing {name} read-only on Stellar testnet.{" "}
              <button className="link-btn" onClick={signOut}>
                Connect a wallet
              </button>{" "}
              to act.
            </div>
          )}
          {council && signer && (
            <div className="banner">
              This vault belongs to an owners' council of {council.members.length}
              {role === "member"
                ? `. Your changes are filed as proposals; they run once ${council.threshold} members approve them under Rules.`
                : ". You are not one of its members, so you can only look."}
            </div>
          )}
          {snap && !council && signer && role === "viewer" && (
            <div className="banner bad-banner">
              You are signed in as <span className="mono">{short(signer.address)}</span>, but this vault belongs to <span className="mono">{short(snap.owner)}</span>.
            </div>
          )}
          {snap?.paused && <div className="banner bad-banner">Payments are paused. Nothing leaves the vault until the owner resumes them.</div>}
          {busy && !toast && <div className="banner waiting" role="status">{busy}: {signed ? "signed, saving it on the network…" : "approve it in your wallet…"}</div>}
          {toast && (
            <div className={`banner ${toast.ok ? "ok-banner" : "bad-banner"}`} role="status">
              {toast.text}{" "}
              {toast.hash && (
                <a className="mono" href={txUrl(toast.hash)} target="_blank" rel="noreferrer">
                  {toast.hash.slice(0, 10)}…
                </a>
              )}{" "}
              <button className="link-btn" onClick={() => setToast(null)}>
                Dismiss
              </button>
            </div>
          )}
          {group?.savings && selected && (
            <Sections
              group={group}
              selected={selected}
              snaps={{ [selected]: snap, ...(partnerId ? { [partnerId]: partner } : {}) }}
              waiting={waitingIn}
              onSelect={setSelected}
            />
          )}
          {loadErr ? (
            <p className="error">This vault could not be read: {loadErr}</p>
          ) : pageProps ? (
            <div className="page-in" key={`${shown}:${selected}`}>
              <PageView {...pageProps} />
            </div>
          ) : (
            <p className="muted">Reading {name} from Stellar testnet…</p>
          )}
        </main>
      </div>

      {gate === "connect" && <ConnectPanel onSigner={setSigner} onLookAround={() => setViewing(true)} />}
      {gate === "first" && signer && (
        <CreatePanel
          signer={signer}
          first
          onDemo={() => setViewing(true)}
          onCreated={(vault, name) => {
            setCompanies(saveCompany(signer.address, { vault, name }));
            setSelected(vault);
            setPage("overview");
          }}
        />
      )}
      {(panel === "add" || panel === "savings") && signer && (
        <CreatePanel
          start={panel === "savings" ? "savings" : "bills"}
          savingsFor={panel === "savings" && snap && !snap.lending ? name : undefined}
          signer={signer}
          first={false}
          onDemo={() => setPanel(null)}
          onClose={() => setPanel(null)}
          onCreated={(vault, n) => {
            setCompanies(saveCompany(signer.address, { vault, name: n }));
            setSelected(vault);
            setPanel(null);
            setPage("overview");
          }}
        />
      )}
      {panel === "limits" && snap && <LimitsPanel snap={snap} send={send} problem={problem} council={role === "member"} onClose={() => setPanel(null)} />}
      {panel === "bill" && snap && selected && <BillPanel vault={selected} snap={snap} send={send} problem={problem} council={role === "member"} onClose={() => setPanel(null)} />}
      {panel === "payee" && <PayeePanel send={send} problem={problem} council={role === "member"} onClose={() => setPanel(null)} />}
      {panel === "withdraw" && signer && snap && <WithdrawPanel snap={snap} to={signer.address} send={send} problem={problem} onClose={() => setPanel(null)} />}
      {panel === "deposit" && selected && snap && (
        <DepositPanel
          name={name}
          vaults={group?.savings ? { bills: group.main.vault, savings: group.savings.vault } : snap.token === BLEND_USDC ? { savings: selected } : { bills: selected }}
          signer={signer}
          onOpenSavings={
            signer && role === "owner"
              ? async (onStep) => {
                  const c = await openSavings(signer, name, onStep);
                  setTokens((t) => ({ ...t, [selected]: snap.token, [c.vault]: BLEND_USDC }));
                  saveCompany(signer.address, c);
                  setCompanies((cs) => (cs.some((x) => x.vault === c.vault) ? cs : [...cs, c]));
                  return c.vault;
                }
              : undefined
          }
          onClose={() => setPanel(null)}
          onDone={async () => {
            await Promise.all([reload(), readPartner.current?.()]);
          }}
        />
      )}
    </>
  );
}
