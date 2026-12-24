import { test } from "node:test";
import assert from "node:assert/strict";
import { payeesIn } from "./payees.ts";

const op = (values: string[], extra = {}) => ({ type: "invoke_host_function", transaction_successful: true, parameters: values.map((value) => ({ type: "x", value })), ...extra });
test("payees come from this vault's own set_payee and block_payee calls", () => {
  const ops = [
    op(["V", "set_payee", "A", "1"]),
    op(["V", "set_payee", "A", "1"]), // approved twice: listed once
    op(["V", "block_payee", "OWNER", "B"]),
    op(["OTHER", "set_payee", "C", "1"]),
    op(["V", "set_payee", "D", "1"], { transaction_successful: false }),
    op(["V", "pause", "OWNER"]),
    { type: "payment" },
  ];
  assert.deepEqual(payeesIn(ops, "V", (v) => v), ["A", "B"]);
  assert.deepEqual(payeesIn([op(["V", "set_payee", "A", "1"])], "V", () => { throw new Error("unreadable"); }), []);
});
