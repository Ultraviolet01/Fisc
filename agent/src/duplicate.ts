// Is this bill the same invoice as one already listed? Used by the dashboard, before a bill is
// added, and by the agent, before it pays one alone. No imports beyond guard.ts, so both can.
//
// A copy sent again rarely looks identical: the number is written another way, the amount or date
// is nudged, the account is swapped. So nothing here compares whole fields. An invoice is matched on
// what survives an edit, and any two of supplier, number, and amount with date are enough:
//
//   supplier (same account, or a name that reads the same) + number
//   number + amount, whoever it claims to be from
//   supplier + amount, due within a week, whatever the number says
//
// It only ever flags. The owner can still add the bill; the agent hands it over instead of paying.

import { foldName, levenshtein } from "./guard.ts";

export interface Listed {
  payee: string;
  /** The bill's name. For a read invoice: the supplier, then the invoice number. */
  memo: string;
  amount?: bigint;
  /** Unix seconds. */
  due?: bigint;
}

const DAY = 86_400n;
/** Cyrillic and Greek letters that look like Latin ones. */
const TWINS: Record<string, string> = Object.fromEntries([..."аaвbеeкkмmнhоoрpсcтtуyхxіiјjѕsԁdԛqԝwαaβbεeικιiκkνvοoρpτtυuχx"].reduce<[string, string][]>((o, c, i, all) => (i % 2 ? o : [...o, [c, all[i + 1]]]), []));

/** One plain form: full-width, accented, invisible and look-alike characters folded; every script's digits as 0-9. */
function plain(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/[\p{M}\p{Cf}\p{Cc}]/gu, (c) => (/\s/.test(c) ? " " : ""))
    .replace(/\p{Nd}/gu, (c) => {
      // Each script's ten digits are consecutive: count back to its zero.
      let n = 0;
      for (let p = c.codePointAt(0)! - 1; n < 9 && /\p{Nd}/u.test(String.fromCodePoint(p)) && (p + 1) % 16 !== 0 && (p + 1) % 16 !== 6; p--) n++;
      return /[0-9]/.test(c) ? c : String(n);
    })
    .toLowerCase()
    .replace(/[^\x00-\x7f]/g, (c) => TWINS[c] ?? c);
}

const FILLER = /^(invoice|inv|bill|number|num|no|nr|ref|reference|copy|duplicate|resent|revised|rev|reminder|final|second|notice|updated?|corrected|new|for|from|the|payment|due|usdc)$/;
const YEAR = /^(19|20)\d\d$/;
const bare = (run: string) => run.replace(/^0+(?=\d)/, "");

interface Parts { name: string; text: string; numbers: Set<string>; strong: boolean }

/** A bill's name split into who it is from and which invoice it is. */
export function parts(memo: string): Parts {
  const words = plain(memo).split(/\s+/).map((w) => w.replace(/^[^a-z0-9#]+|[^a-z0-9]+$/g, "")).filter(Boolean);
  const names: string[] = [], refs: string[][] = [], raw: string[] = [];
  let strong = false;
  for (const w of words) {
    // "Northw1nd" is a name with a digit in it; "NW-1042", "#7", "2026/001" and "8O5O" are numbers.
    const isRef = /^#?\d|\d$|\d{2,}/.test(w) || w.split(/[^a-z0-9]+/).some((s) => /\d/.test(s) && /^[\doil]{3,}$/.test(s));
    if (!isRef) { names.push(w); continue; }
    if (names.length > 1 && names.at(-1)!.length <= 4 && !YEAR.test(w)) names.pop(); // the "NW" of "NW 1042"
    const fixed = w
      .replace(/(^|[^a-z0-9])[oil|]+(?=\d)/g, (m) => m.replace(/o/g, "0").replace(/[il|]/g, "1"))
      .replace(/(?<=\d)[oil|sbz]+(?=\d)/g, (m) => m.replace(/o/g, "0").replace(/[il|]/g, "1").replace(/s/g, "5").replace(/b/g, "8").replace(/z/g, "2"))
      .replace(/(?<=\d)[oil|]+$/, (m) => m.replace(/o/g, "0").replace(/[il|]/g, "1"));
    const runs = fixed.match(/\d+/g)!;
    if (/[a-z#]/.test(fixed)) strong = true;
    refs.push(runs.map(bare));
    raw.push(...runs);
  }
  const all = refs.flat();
  if (all.length === 1 && YEAR.test(all[0]) && !strong) return { name: nameOf(names), text: names.join(" "), numbers: new Set(), strong: false }; // "Hosting 2027" has no number; "NW-2027" does
  if (raw.join("").length >= 3) strong = true;
  const numbers = new Set<string>();
  if (all.length) {
    numbers.add(all.join("-")); // 2026/001 is 2026-1
    numbers.add(bare(raw.join(""))); // NW-10-42 is NW-1042
    // One long enough word on its own: "NW-1042 rev 2" is still 1042.
    for (const r of refs) if (r.join("").length >= 3 && !(r.length === 1 && YEAR.test(r[0]))) numbers.add(r.join("-"));
  }
  return { name: nameOf(names), text: names.join(" "), numbers, strong };
}
const nameOf = (words: string[]) => foldName(words.filter((w) => !FILLER.test(w)).join(" "));

function sameName(a: string, b: string): boolean {
  const [s, l] = a.length < b.length ? [a, b] : [b, a];
  if (s.length < 4) return false;
  return s === l || levenshtein(a, b) <= Math.min(2, Math.floor(s.length / 5)) || (s.length >= 6 && l.startsWith(s));
}

/** Why `a` looks like the same invoice as `b`, or null. */
export function sameInvoice(a: Listed, b: Listed): string | null {
  const x = parts(a.memo), y = parts(b.memo);
  const account = a.payee === b.payee;
  const supplier = account || sameName(x.name, y.name);
  const amount = a.amount !== undefined && a.amount === b.amount;
  const within = (days: bigint) => a.due === undefined || b.due === undefined || (a.due > b.due ? a.due - b.due : b.due - a.due) < days * DAY;
  const number = [...x.numbers].some((n) => y.numbers.has(n));
  // "Flat 12" every month is a place, not an invoice number: a short number counts only near the same date.
  const telling = x.strong || y.strong;
  if (number && supplier && (telling || within(25n))) return account ? "the same invoice number" : "the same invoice number, but to a different account";
  if (number && telling && amount) return "the same invoice number and amount, under another name";
  if (supplier && amount && within(7n)) return account ? "the same payee and amount, due within a week" : "the same supplier and amount, due within a week, but to a different account";
  if (account && !x.numbers.size && !y.numbers.size && x.text === y.text && within(25n)) return "the same payee and name";
  return null;
}

/** The first of `listed` that `bill` looks like a copy of. */
export function duplicateOf<T extends Listed>(bill: Listed, listed: T[]): { of: T; why: string } | undefined {
  for (const of of listed) {
    const why = sameInvoice(bill, of);
    if (why) return { of, why };
  }
  return undefined;
}

/** Records numbered below the newest listed one that the list left out, a few at a time. Any failure throws. */
export async function unlisted<T extends { id: number }>(listed: T[], read: (id: number) => Promise<T | undefined>, skip: (id: number) => boolean = () => false): Promise<T[]> {
  const have = new Set(listed.map((x) => x.id));
  const ids: number[] = [];
  for (let id = 1; id < Math.max(0, ...have); id++) if (!have.has(id) && !skip(id)) ids.push(id);
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += 10) {
    for (const [j, x] of (await Promise.all(ids.slice(i, i + 10).map(read))).entries()) {
      if (!x) throw new Error(`record #${ids[i + j]} could not be read`); // never a guess about the past
      out.push(x);
    }
  }
  return out;
}
