import { test } from "node:test";
import assert from "node:assert/strict";
import { StrKey } from "@stellar/stellar-sdk";
import { STELLAR_CCTP, burnArgs, exportArgs, checkBurnArgs, contractToBytes32, forwarderHookData } from "./cctp.ts";

const VAULT = "CDWWEHQKODPXPVUELPZRS5SE3UNN3DSDHG7QUOXFRJYZ5LK7RZJYJPET";

test("hook data follows Circle's layout", () => {
  const h = Buffer.from(forwarderHookData(VAULT).slice(2), "hex");
  assert.ok(h.subarray(0, 24).every((b) => b === 0));
  assert.equal(h.readUInt32BE(24), 0);
  assert.equal(h.readUInt32BE(28), 56);
  assert.equal(h.subarray(32).toString("utf8"), VAULT);
});

test("both mintRecipient and destinationCaller are the forwarder", () => {
  const a = burnArgs(2_000_000n, VAULT);
  const f = "0x" + Buffer.from(StrKey.decodeContract(STELLAR_CCTP.forwarder)).toString("hex");
  assert.equal(a.mintRecipient, f);
  assert.equal(a.destinationCaller, f);
  assert.equal(a.destinationDomain, 27);
});

test("a burn that would strand the USDC is refused", () => {
  const a = burnArgs(1n, VAULT);
  assert.throws(() => checkBurnArgs({ ...a, mintRecipient: contractToBytes32(VAULT) }, VAULT));
  assert.throws(() => checkBurnArgs({ ...a, destinationCaller: "0x" + "00".repeat(32) }, VAULT));
  assert.throws(() => forwarderHookData("not-an-address"));
});

test("burning to Ethereum pads the address and refuses a 7th decimal", () => {
  const a = exportArgs(5_000_000n * 10n, "0x" + "ab".repeat(20));
  assert.equal(a.mint_recipient.length, 32);
  assert.equal(a.mint_recipient.subarray(12).toString("hex"), "ab".repeat(20));
  assert.equal(a.destination_domain, 0);
  assert.throws(() => exportArgs(1n, "0x" + "ab".repeat(20)), /6 decimals/);
  assert.throws(() => exportArgs(10n, "G..."), /Ethereum/);
});
