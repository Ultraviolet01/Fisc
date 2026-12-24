// The vault stores a status per payee but no list, so the accounts to ask about come from its
// bills, its events (the network keeps about 7 days), the owner's own past transactions, and
// what this browser has seen. The status always comes from the vault itself.

const key = (vault: string) => `fisc-payees:${vault}`;

export function knownPayees(vault: string): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(key(vault)) ?? "[]");
    return Array.isArray(v) ? v.filter((a) => typeof a === "string" && /^[GC][A-Z2-7]{55}$/.test(a)) : [];
  } catch {
    return [];
  }
}

/** Remember these accounts; true if any is new. */
export function rememberPayees(vault: string, accounts: string[]): boolean {
  const before = knownPayees(vault), all = [...new Set([...before, ...accounts])];
  if (all.length === before.length) return false;
  try {
    localStorage.setItem(key(vault), JSON.stringify(all));
    return true;
  } catch {
    return false; // private mode: the events still list recent ones
  }
}

/** One operation as Horizon lists it. */
export interface HorizonOp {
  type: string;
  transaction_successful?: boolean;
  parameters?: { type: string; value: string }[];
}
/** The payees these operations approved, reset or blocked on this vault. `decode` reads one base64 argument. */
export function payeesIn(ops: HorizonOp[], vault: string, decode: (value: string) => unknown): string[] {
  const out = new Set<string>();
  for (const o of ops) {
    if (o.type !== "invoke_host_function" || o.transaction_successful === false || (o.parameters?.length ?? 0) < 3) continue;
    try {
      const [contract, method, a, b] = o.parameters!.map((p) => p.value);
      if (decode(contract) !== vault) continue;
      const m = decode(method);
      if (m === "set_payee") out.add(String(decode(a)));
      if (m === "block_payee" && b) out.add(String(decode(b)));
    } catch {
      /* an argument this page cannot read is not one of these calls */
    }
  }
  return [...out];
}
