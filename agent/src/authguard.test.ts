import { test } from "node:test";
import assert from "node:assert/strict";
import { Address, Keypair, xdr } from "@stellar/stellar-sdk";
import { guardAuth } from "./authguard.ts";
import { vaultsToServe, KNOWN_VAULT_CODE } from "./registry.ts";

const VAULT = "CCCOVMOIEBRV6DMGK65SWNK76JUNPXMBAGVQFKBYIB6RDQLNWC3F4LCJ";
const XLM = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
const agent = Keypair.random().publicKey();

const invocation = (contract: string, fn: string, subs: xdr.SorobanAuthorizedInvocation[] = []) =>
  new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({ contractAddress: new Address(contract).toScAddress(), functionName: fn, args: [] }),
    ),
    subInvocations: subs,
  });
const entry = (inv: xdr.SorobanAuthorizedInvocation) =>
  new xdr.SorobanAuthorizationEntry({ credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(), rootInvocation: inv });

test("the agent signs a plain call to the vault it serves", () => {
  guardAuth([entry(invocation(VAULT, "pay"))], VAULT);
  guardAuth([], VAULT); // calls that need no authority at all
  guardAuth(undefined, VAULT);
});

test("the agent refuses a call that would authorise another contract", () => {
  assert.throws(() => guardAuth([entry(invocation(XLM, "transfer"))], VAULT), /not to/);
});

test("the agent refuses a vault call that asks it to authorise more inside (a fake vault moving the agent's XLM)", () => {
  assert.throws(() => guardAuth([entry(invocation(VAULT, "pay", [invocation(XLM, "transfer")]))], VAULT), /further call/);
});

test("the agent refuses a function it never calls, where one is named", () => {
  assert.throws(() => guardAuth([entry(invocation(VAULT, "withdraw"))], VAULT, ["record"]), /never calls/);
});

test("a registered contract running unknown code is not served, whatever agent it names", async () => {
  const known = [...KNOWN_VAULT_CODE][0];
  const r = await vaultsToServe(agent, undefined, ["CFAKE", "CREAL"], async (id) =>
    id === "CFAKE" ? { agent, expires: 10n ** 12n, code: "ab".repeat(32) } : { agent, expires: 10n ** 12n, code: known },
  );
  assert.deepEqual(r.serve, ["CREAL"]);
  assert.match(r.skipped[0].why, /unknown code/);
});
