// The Export button: an Excel treasury report for a period the owner picks.

import { useEffect, useRef, useState } from "react";
import type { Snapshot, VaultEvent } from "../chain";

type Preset = "month" | "lastmonth" | "30d" | "all" | "custom";
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

export function presetDates(p: Preset, now = new Date()): { from: string; to: string } {
  const y = now.getUTCFullYear(), m = now.getUTCMonth();
  if (p === "month") return { from: isoDay(new Date(Date.UTC(y, m, 1))), to: "" };
  if (p === "lastmonth") return { from: isoDay(new Date(Date.UTC(y, m - 1, 1))), to: isoDay(new Date(Date.UTC(y, m, 0))) };
  if (p === "30d") return { from: isoDay(new Date(now.getTime() - 29 * 86_400_000)), to: "" };
  return { from: "", to: "" };
}

const PRESETS: [Preset, string][] = [
  ["month", "This month"],
  ["lastmonth", "Last month"],
  ["30d", "Last 30 days"],
  ["all", "All time"],
];

export function ExportButton({ vaultId, company, snap, events, label = "Export" }: { vaultId: string; company: string; snap: Snapshot; events: VaultEvent[] | null; label?: string }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [preset, setPreset] = useState<Preset>("month");
  const [{ from, to }, setDates] = useState(() => presetDates("month"));
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);
  const pick = (p: Preset) => {
    setPreset(p);
    if (p !== "custom") setDates(presetDates(p));
  };
  const badRange = Boolean(from && to && from > to);
  const run = async () => {
    setBusy(true);
    setFailed(null);
    try {
      const mod = await import("../exportReport");
      await mod.downloadReport(vaultId, company, snap, events, { from: from ? Date.parse(`${from}T00:00:00Z`) : null, to: to ? Date.parse(`${to}T23:59:59.999Z`) : null });
      setOpen(false);
    } catch (e) {
      setFailed(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <span ref={box} className="export-wrap">
      <button className="btn" onClick={() => setOpen((o) => !o)} aria-expanded={open} title="Excel workbook: summary, activity, payments, ledger and wallets">
        {label}
      </button>
      {open && (
        <div className="export-pop card" role="dialog" aria-label="Export to Excel">
          <b>Export to Excel</b>
          <span className="muted small">Summary, Activity, Payments, Ledger and Wallets. Pick the period; balances are as of now.</span>
          <div className="export-presets">
            {PRESETS.map(([k, t]) => (
              <button key={k} className={`chip-btn ${preset === k ? "on" : ""}`} onClick={() => pick(k)}>
                {t}
              </button>
            ))}
          </div>
          <div className="two">
            <label className="field">
              <span className="label">From</span>
              <input type="date" value={from} max={to || undefined} onChange={(e) => (setPreset("custom"), setDates({ from: e.target.value, to }))} />
            </label>
            <label className="field">
              <span className="label">To</span>
              <input type="date" value={to} min={from || undefined} onChange={(e) => (setPreset("custom"), setDates({ from, to: e.target.value }))} />
              <span className="hint">{to ? "" : "Empty: up to now"}</span>
            </label>
          </div>
          {badRange && <span className="small error">From is after To.</span>}
          {failed && <span className="small error">Export failed: {failed.slice(0, 140)}</span>}
          <button className="btn primary" onClick={run} disabled={busy || badRange}>
            {busy ? "Preparing…" : "Download .xlsx"}
          </button>
        </div>
      )}
    </span>
  );
}
