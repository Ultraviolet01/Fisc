// Downloads the treasury report as an Excel workbook (.xlsx), built in the
// browser from the vault's live data. ExcelJS loads only when asked.

import deployment from "../../deployments/testnet.json";
import { cashFlows, councilSnapshot, history, snapshot, type Snapshot, type VaultEvent } from "./chain";
import { buildReport, type Range } from "./report";
import { tokenName, who } from "./pages/shared";

const TEAL = "FF0B5C55";

export async function downloadReport(vaultId: string, company: string, s: Snapshot, events: VaultEvent[] | null, range: Range = { from: null, to: null }): Promise<void> {
  const lendingId = (deployment as { lending_vault?: string }).lending_vault;
  const [{ default: ExcelJS }, flows, evs, council, lending] = await Promise.all([
    import("exceljs"),
    cashFlows(s.token, vaultId).catch(() => null),
    events ? Promise.resolve(events) : history(vaultId).catch(() => null),
    councilSnapshot(s.owner).then((c) => ({ id: s.owner, members: c.members, threshold: c.threshold })).catch(() => null),
    lendingId && lendingId !== vaultId
      ? snapshot(lendingId).then((l) => ({ id: lendingId, name: "Blend lending", balance: l.balance, lent: l.positions.reduce((t, [, v]) => t + BigInt(v), 0n) })).catch(() => null)
      : Promise.resolve(null),
  ]);
  const now = Date.now();
  const sheets = buildReport({ vaultId, company, tokenName: tokenName(s.token), snap: s, events: evs, flows, council, lending, name: who, now, range });

  const wb = new ExcelJS.Workbook();
  wb.creator = "Fisc";
  wb.created = new Date(now);
  for (const sh of sheets) {
    const summary = sh.name === "Summary";
    const ws = wb.addWorksheet(sh.name, { views: [{ state: "frozen", ySplit: summary ? 0 : 1 }] });
    ws.columns = sh.columns.map((c) => ({ header: summary ? undefined : c.header, width: c.width }));
    if (!summary) {
      const head = ws.getRow(1);
      head.font = { bold: true, color: { argb: "FFFFFFFF" } };
      head.fill = { type: "pattern", pattern: "solid", fgColor: { argb: TEAL } };
      head.alignment = { vertical: "middle" };
      head.height = 20;
    }
    for (const row of sh.rows) {
      const added = ws.addRow(row);
      // Text from the chain (bill memos, reasons) that looks like a formula stays text.
      added.eachCell((c) => {
        if (typeof c.value === "string" && /^[=+\-@]/.test(c.value)) c.numFmt = "@";
      });
    }
    sh.columns.forEach((c, i) => {
      if (c.money) ws.getColumn(i + 1).numFmt = "#,##0.00##;[Red]-#,##0.00##";
    });
    if (summary) {
      ws.getCell("A1").font = { bold: true, size: 14, color: { argb: TEAL } };
      for (const label of ["Balances (now)", "Activity in the period", "Rules"]) {
        const r = sh.rows.findIndex((x) => x[0] === label) + 1;
        if (r > 0) {
          ws.getRow(r).font = { bold: true, color: { argb: "FFFFFFFF" } };
          ["A", "B"].forEach((col) => (ws.getCell(`${col}${r}`).fill = { type: "pattern", pattern: "solid", fgColor: { argb: TEAL } }));
        }
      }
      sh.rows.forEach((x, k) => {
        if (typeof x[1] === "number" && /\(USDC\)/.test(String(x[0]))) ws.getCell(`B${k + 1}`).numFmt = "#,##0.00##;[Red]-#,##0.00##";
      });
      ws.getColumn(2).alignment = { horizontal: "right" };
      const total = sh.rows.findIndex((x) => String(x[0]).startsWith("Total treasury")) + 1;
      if (total > 0) ws.getRow(total).font = { bold: true };
    }
    const link = sh.columns.findIndex((c) => c.header === "Link") + 1;
    if (link > 0)
      ws.eachRow((row, n) => {
        const cell = row.getCell(link);
        if (n > 1 && typeof cell.value === "string" && cell.value) {
          cell.value = { text: "View", hyperlink: cell.value };
          cell.font = { color: { argb: "FF0563C1" }, underline: true };
        }
      });
  }

  const buf = await wb.xlsx.writeBuffer();
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
  const d = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const span = range.from === null && range.to === null ? "all-time" : `${range.from === null ? "start" : d(range.from)}-to-${range.to === null ? "present" : d(range.to)}`;
  a.download = `fisc-${company.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || vaultId.slice(0, 8)}-${span}.xlsx`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
