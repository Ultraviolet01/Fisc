import { test } from "node:test";
import assert from "node:assert/strict";
import { CSV_TEMPLATE, cells, csvDuplicate, parseBillsCsv } from "./billsCsv.ts";

const NW = "GCFGWY7RQBGJFVCHFRLSV7V62YMB463JD2NOGS4ERR5VJSA5626KI7OO";
const AT = "GB4RD4SSFAPCGOKKDYKLH6ZPTIA4PSIF3PRQPF6WDGKJGZD7ZEJTV6SG";

test("cells handle quotes and commas", () => {
  assert.deepEqual(cells('"Atlas, annual","say ""hi""",1'), ["Atlas, annual", 'say "hi"', "1"]);
});

test("a good file becomes bills", () => {
  const csv = `\uFEFFBill,Payee,Amount,Due,Repeats\r\nNorthwind,${NW},2.40,2027-01-20,monthly\r\n"Atlas, support",${AT},"1,500",2027-02-01,\r\nDomain,${NW},0.6,2027-03-01,365\r\n`;
  const { bills, errors } = parseBillsCsv(csv, "2026-12-21");
  assert.deepEqual(errors, []);
  assert.equal(bills.length, 3);
  assert.equal(bills[0].amount, 24_000_000n);
  assert.equal(bills[0].period, 30n * 86400n);
  assert.equal(bills[0].firstDue, BigInt(Date.parse("2027-01-20T00:00:00Z") / 1000));
  assert.equal(bills[1].memo, "Atlas, support");
  assert.equal(bills[1].amount, 15_000_000_000n);
  assert.equal(bills[1].period, 0n);
  assert.equal(bills[2].period, 365n * 86400n);
});

test("the template parses", () => {
  assert.equal(parseBillsCsv(CSV_TEMPLATE, "2026-12-21").bills.length, 1);
});

test("one bad row imports nothing and says which line", () => {
  const csv = `bill,payee,amount,due\nOk,${NW},1,2027-01-01\nBad,0xabc,1,2027-01-01\nPast,${NW},1,2020-01-01\nZero,${NW},0,2027-01-01\nDup,${NW},1,2027-01-01\nDup,${NW},1,2027-01-01`;
  const { bills, errors } = parseBillsCsv(csv, "2026-12-21");
  assert.equal(bills.length, 0);
  assert.equal(errors.length, 4);
  assert.match(errors[0], /^Line 3: "0xabc" is not a Stellar account/);
  assert.match(errors[1], /^Line 4: due date 2020-01-01 is in the past/);
  assert.match(errors[2], /^Line 5: amount "0"/);
  assert.match(errors[3], /^Line 7: the same bill appears twice/);
});

test("missing columns and too many rows are refused", () => {
  assert.match(parseBillsCsv("name,amount\nx,1").errors[0], /No "payee" column/);
  const many = "bill,payee,amount,due\n" + Array.from({ length: 51 }, (_, i) => `b${i},${NW},1,2027-01-01`).join("\n");
  assert.match(parseBillsCsv(many, "2026-12-21").errors[0], /at most 50/);
  assert.deepEqual(parseBillsCsv("").errors, ["The file is empty"]);
});

test("a CSV row that copies an earlier row or a bill in the vault is pointed out, not refused", () => {
  const { bills, errors } = parseBillsCsv(`bill,payee,amount,due\nNorthwind NW-7,${NW},2.4,2027-01-20\nNorthwind nw 07,${NW},2.5,2027-03-20\nAtlas support A-9,${AT},6,2027-01-20\n`, "2026-12-21");
  assert.deepEqual(errors, []);
  assert.equal(csvDuplicate(bills, 0, []), null);
  assert.match(csvDuplicate(bills, 1, [])!, /line 2 has the same invoice number/);
  assert.equal(csvDuplicate(bills, 2, []), null);
  assert.match(csvDuplicate(bills, 2, [{ payee: AT, memo: "Atlas A9", amount: 1n, next_due: 0n }])!, /already in your vault/);
});
