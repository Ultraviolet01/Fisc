import { test } from "node:test";
import assert from "node:assert/strict";
import { StrKey } from "@stellar/stellar-sdk";
import { EVM_CHAINS, STELLAR_CCTP, burnArgs, chain, exportArgs, feeCap, checkBurnArgs, contractToBytes32, forwarderHookData } from "./cctp.ts";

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

test("each network burns its own USDC and sends to its own domain", () => {
  assert.equal(burnArgs(1_000_000n, STELLAR_CCTP.forwarder, "arbitrum").burnToken, EVM_CHAINS.arbitrum.usdc);
  assert.equal(burnArgs(1_000_000n, STELLAR_CCTP.forwarder, "base").burnToken, EVM_CHAINS.base.usdc);
  assert.equal(exportArgs(10n, "0x" + "ab".repeat(20), "arbitrum").destination_domain, 3);
  assert.equal(exportArgs(10n, "0x" + "ab".repeat(20), "base").destination_domain, 6);
  assert.throws(() => chain("polygon"), /unknown network/);
});

test("fast transfers cap the fee and round it up, never past the amount", () => {
  const a = burnArgs(5_000_000n, STELLAR_CCTP.forwarder, "base", 2.3);
  assert.equal(a.minFinalityThreshold, 1000);
  assert.equal(a.maxFee, 1150n); // 5 USDC x 2.3 bp = 0.00115
  assert.equal(burnArgs(5_000_000n, STELLAR_CCTP.forwarder).minFinalityThreshold, 2000);
  assert.equal(burnArgs(5_000_000n, STELLAR_CCTP.forwarder).maxFee, 0n);
  assert.throws(() => feeCap(1n, 1), /whole transfer/);
});

test("amounts convert exactly, and a 7th decimal is refused rather than rounded", async () => {
  const { stellarUnits, exportArgs } = await import("./cctp.ts");
  assert.equal(stellarUnits("1.5"), 15_000_000n);
  assert.equal(stellarUnits("0.000001"), 10n);
  assert.equal(stellarUnits("0.1"), 1_000_000n); // 0.1 is not exact in floating point
  assert.throws(() => exportArgs(stellarUnits("1.0000001"), "0x" + "11".repeat(20)), /6 decimals/);
  assert.throws(() => stellarUnits("1.00000001"));
});
