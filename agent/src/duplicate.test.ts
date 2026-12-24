// The duplicate-invoice regression suite: one real invoice, then every way we know to send it again
// looking different. Each row is a bypass that must stay caught. The second half is as important:
// ordinary bills that look alike and must not be flagged.
import { test } from "node:test";
import assert from "node:assert/strict";
import { duplicateOf, parts, sameInvoice, type Listed } from "./duplicate.ts";
import { Check, decide } from "./guard.ts";

const G = "GCFGWY7RQBGJFVCHFRLSV7V62YMB463JD2NOGS4ERR5VJSA5626KI7OO", F = "GARQJUQYX3E5ZHTSHX4CJE3Y5ED5HUQODSBZY5OZC6DFMTY2OC5MN4WA";
const DAY = 86_400n, DUE = 1_800_000_000n;
const paid: Listed = { payee: G, memo: "Northwind Hosting NW-1042", amount: 1_240n, due: DUE };
const again = (p: Partial<Listed>): Listed => ({ ...paid, ...p });
const same = (p: Partial<Listed>, why?: RegExp) => {
  const got = sameInvoice(again(p), paid);
  assert.ok(got, `not caught: ${JSON.stringify(p, (_, v) => (typeof v === "bigint" ? String(v) : v))}`);
  assert.equal(sameInvoice(paid, again(p)), got, "the order must not matter");
  if (why) assert.match(got, why);
};
/** Everything else changed too, so only the invoice number can give it away. */
const byNumber = (memo: string) => same({ memo, amount: 9_999n, due: DUE + 90n * DAY }, /invoice number/);

test("an exact copy is caught", () => same({}, /same invoice number/));

test("the invoice number written another way is the same number", () => {
  for (const n of ["NW 1042", "nw1042", "NW/1042", "NW_1042", "#1042", "1042", "No. 1042", "no1042", "Invoice NW-1042", "INV NW-1042", "NW-01042", "NW-0001042", "NW-10-42", "(NW-1042)", "NW-1042."])
    byNumber(`Northwind Hosting ${n}`);
});

test("letters passed off as digits do not make a new number", () => {
  for (const n of ["NW-1O42", "NW-I042", "NW-l042", "NW-1o42", "NW-|042"]) byNumber(`Northwind Hosting ${n}`);
});

test("invisible, full-width, accented and foreign characters do not make a new number or a new supplier", () => {
  byNumber("Northwind Hosting NW-10\u200b42"); // zero-width space
  byNumber("Northwind Hosting NW\u00ad-1042"); // soft hyphen
  byNumber("Northwind Hosting NW-\uff11\uff10\uff14\uff12"); // full-width digits
  byNumber("Northwind Hosting NW-\u0661\u0660\u0664\u0662"); // Arabic-Indic digits
  byNumber("Northwind Hosting NW-\u0967\u0966\u096a\u0968"); // Devanagari digits
  byNumber("Northwind\u00a0Hosting\u2003NW\u20111042"); // odd spaces, non-breaking hyphen
  // The account changed as well: now the supplier's name has to match too.
  for (const name of ["Nоrthwind Hоsting", "N\u00f6rthwind Hosting", "Northw1nd Hosting", "NORTHWIND HOSTING LTD", "Northwlnd Hosting", "Northwind Hostlng"])
    same({ payee: F, memo: `${name} NW-1042`, amount: 1n, due: DUE + 90n * DAY }, /different account/);
});

test("a year is not an invoice number, unless it is written as one", () => {
  assert.equal(parts("Hosting 2027").numbers.size, 0);
  assert.equal(parts("Rent May 2027").numbers.size, 0);
  assert.ok(sameInvoice(again({ memo: "Northwind NW-2027", amount: 5n }), again({ memo: "Northwind nw2027", due: DUE + 90n * DAY })));
});

test("words added around the number do not hide it", () => {
  for (const memo of ["Northwind Hosting NW-1042 rev 2", "Northwind Hosting NW-1042 (copy)", "FINAL REMINDER Northwind Hosting NW-1042", "Northwind Hosting invoice NW-1042 resent 2027", "NW-1042 Northwind Hosting", "Northwind Hosting NW-1042-A"]) byNumber(memo);
});

test("changing any one field is caught, and says what still matches", () => {
  same({ amount: 1_241n }, /same invoice number$/);
  same({ due: DUE + 200n * DAY }, /same invoice number$/);
  same({ payee: F }, /different account/); // the classic: same invoice, new bank details
  same({ memo: "Northwind Hosting NW-1043" }, /same payee and amount/); // renumbered
  same({ memo: "Northwind Hosting" }, /same payee and amount/); // number dropped
  same({ memo: "Zenith Partners NW-1042" }, /same invoice number/); // renamed
});

test("changing two fields is caught while two of supplier, number, and amount with date survive", () => {
  same({ payee: F, amount: 1_300n }, /different account/); // name and number left
  same({ payee: F, memo: "Northwind Hosting NW-2001" }, /supplier and amount.*different account/); // name, amount and date left
  same({ payee: F, memo: "Zenith Partners NW-1042" }, /number and amount, under another name/); // number and amount left
  same({ memo: "Zenith Partners NW-2001" }, /same payee and amount/); // account, amount and date left
  same({ memo: "Northwind Hosting NW-2001", due: DUE + 6n * DAY }, /within a week/);
});

/** xorshift: a fixed seed, so a failure replays. */
let s = 0x1042_2026;
const below = (n: number) => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return (s >>> 0) % n; };

test("random disguises, five at a time, never hide the number from a known account", () => {
  const disguise: ((t: string) => string)[] = [
    (t) => t.toUpperCase(),
    (t) => t.replace("-", ["", " ", "/", ".", " - ", "\u2013"][below(6)]),
    (t) => t.replace(/ /g, () => [" ", "  ", "\u00a0", "\u2009"][below(4)]),
    (t) => t.replace(/0/g, () => ["0", "o", "O", "\uff10"][below(4)]),
    (t) => `${["", "RE: ", "Invoice ", "copy of "][below(4)]}${t}`,
    (t) => `${t}${["", ".", " (resent)", " rev 3", " - reminder"][below(5)]}`,
    (t) => { const i = below(t.length); return `${t.slice(0, i)}\u200b${t.slice(i)}`; },
    (t) => t.replace(/[ao]/, (c) => ({ a: "а", o: "о" })[c]!), // Cyrillic
    (t) => t.replace(/(\d{4,})/, (n) => "0".repeat(below(4)) + n),
  ];
  for (let i = 0; i < 5_000; i++) {
    const n = 2_100 + below(7_000), name = ["Northwind Hosting", "Atlas Cloud", "Harbor Office"][below(3)];
    const first: Listed = { payee: G, memo: `${name} ${["INV", "NW", "A"][below(3)]}-${n}`, amount: 100n, due: DUE };
    let memo = first.memo;
    for (let k = 0; k < 5; k++) memo = disguise[below(disguise.length)](memo);
    assert.ok(sameInvoice({ payee: G, memo, amount: 101n, due: DUE + 60n * DAY }, first), `"${memo}" hid "${first.memo}" (${[...parts(memo).numbers]})`);
  }
});

test("ordinary bills that look alike are left alone", () => {
  const no = (a: Listed, b: Listed) => assert.equal(sameInvoice(a, b), null, `flagged: "${a.memo}" and "${b.memo}"`);
  // The next invoice from the same supplier.
  no(again({ memo: "Northwind Hosting NW-1043", amount: 1_300n, due: DUE + 30n * DAY }), paid);
  no(again({ memo: "Northwind Hosting NW-1043", due: DUE + 30n * DAY }), paid);
  no(again({ memo: "Northwind Hosting NW-1043", due: DUE + 7n * DAY }), paid); // weekly, same price
  // Months, years and places are not invoice numbers.
  no(again({ memo: "Hosting January 2027" }), again({ memo: "Hosting February 2027", amount: 1_250n, due: DUE + 30n * DAY }));
  no(again({ memo: "Rent Flat 12" }), again({ memo: "Rent Flat 12", due: DUE + 30n * DAY }));
  no(again({ memo: "Office cleaning" }), again({ memo: "Office cleaning", due: DUE + 30n * DAY }));
  // Another supplier that happens to use the same number, or the same price.
  no(paid, { payee: F, memo: "Atlas Cloud AC-1042", amount: 600n, due: DUE });
  no(paid, { payee: F, memo: "Atlas Cloud AC-77", amount: 1_240n, due: DUE });
  // The demo company's own bills.
  no({ payee: G, memo: "Northwind domain renewal", amount: 6n, due: DUE }, { payee: G, memo: "Northwind Hosting monthly", amount: 24n, due: DUE });
});

test("the limit: an invoice with two of the three changed is a new invoice to anyone reading it", () => {
  assert.equal(sameInvoice(again({ memo: "Northwind Hosting NW-2001", amount: 1_300n }), paid), null);
});

test("the agent hands a copy to the owners instead of paying it, and never the reverse", () => {
  const known = [{ name: "Northwind Hosting", address: G }];
  const bill = { id: 9, payee: G, amount: 1_240n, memo: "Northwind Hosting NW 1O42", due: DUE };
  const twin = duplicateOf(bill, [{ ...paid, id: 3 }])!;
  assert.equal(twin.of.id, 3);
  assert.deepEqual(decide(bill, Check.Ok, known, [1_240n]), { action: "pay", reason: "inside every rule" });
  const d = decide(bill, Check.Ok, known, [1_240n], DUE, twin.why);
  assert.equal(d.action, "propose");
  assert.equal(d.reason, "duplicate");
  // A refusal by the vault stays a refusal.
  for (const c of [Check.Paused, Check.NotDue, Check.PayeeBlocked, Check.BillInactive]) assert.equal(decide(bill, c, known, [], DUE, twin.why).action, "skip");
});
