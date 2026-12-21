// Lending idle cash on Blend. Blend's testnet pool lends only its own test USDC, so bills are
// paid from a vault in Circle's USDC and lending runs from a separate vault in Blend's test USDC.
// A vault that lends itself shows its own position; the bills vault shows the lending vault.

import { useEffect, useState } from "react";
import deployment from "../../../deployments/testnet.json";
import { snapshot, type Snapshot } from "../chain";
import { short } from "../model";
import { type PageProps, amt, contractUrl, invested } from "./shared";

const LENDING = (deployment as { lending_vault?: string }).lending_vault;

export function LendingCard({ p }: { p: PageProps }) {
  const s = p.snap;
  const own = s.positions.length > 0;
  const [lv, setLv] = useState<Snapshot | null | undefined>(undefined);
  useEffect(() => {
    if (own || !LENDING || LENDING === p.vaultId) return;
    let live = true;
    snapshot(LENDING).then((x) => live && setLv(x)).catch(() => live && setLv(null));
    return () => {
      live = false;
    };
  }, [own, p.vaultId]);
  const target = s.positions[0]?.[0];
  const lent = invested(s);
  if (own || !LENDING || LENDING === p.vaultId)
    return (
      <section className="card card-pad add-wallet">
        <b>Lending · Blend pool</b>
        <span className="num">{lent > 0n ? `${amt(lent)} lent, interest included` : "Nothing lent right now"}</span>
        <span className="muted small">
          Fisc lends only spare cash: what is above the buffer and the next 14 days of bills ({amt(s.spare)} spare now).
          {target && (
            <>
              {" "}Lent through <a className="mono" href={contractUrl(target)} target="_blank" rel="noreferrer">{short(target)}</a>, which can only return it to this vault.
            </>
          )}
        </span>
        {p.canAct && lent > 0n && target && (
          <button className="btn sm" style={{ alignSelf: "flex-start" }} disabled={!!p.busy} onClick={() => p.send("Bring savings back", "recall", { caller: s.owner, target, amount: lent })}>
            Bring it all back to the vault
          </button>
        )}
      </section>
    );
  return (
    <section className="card card-pad add-wallet">
      <b>Lending · Blend pool</b>
      <span className="num">{lv ? `${amt(invested(lv))} lent (Blend test USDC)` : lv === null ? "Could not read the lending vault" : "Reading…"}</span>
      <span className="muted small">
        Bills are paid in Circle USDC from this vault. Blend's testnet pool lends only Blend's own test USDC, so idle cash is lent from a separate vault,{" "}
        <a className="mono" href={contractUrl(LENDING)} target="_blank" rel="noreferrer">{short(LENDING)}</a>
        {lv ? `, which holds ${amt(lv.balance)} of Blend test USDC in cash and lends only what is above its buffer.` : "."}
      </span>
    </section>
  );
}
