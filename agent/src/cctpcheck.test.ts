import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { creditedTo, decodeBurn, decodeReceive, hookNames, DEPOSIT_FOR_BURN, SEPOLIA_USDC, STELLAR_DOMAIN, STELLAR_TOKEN_MESSENGER, type Receipt } from "./cctpcheck.ts";

// The real receipts of the bills vault's CCTP round trip (deployments/showcase.json).
const fx = (n: string) => JSON.parse(readFileSync(new URL(`./fixtures/${n}`, import.meta.url), "utf8"));
const burn: Receipt = fx("cctp-sepolia-burn.json");
const mint: Receipt = fx("cctp-sepolia-mint.json");
const ops = fx("cctp-stellar-mint-ops.json");
const VAULT = "CCCOVMOIEBRV6DMGK65SWNK76JUNPXMBAGVQFKBYIB6RDQLNWC3F4LCJ";
const clone = (r: Receipt): Receipt => JSON.parse(JSON.stringify(r));
const burnLog = (r: Receipt) => r.logs.find((l) => l.topics[0] === DEPOSIT_FOR_BURN)!;

test("a real CCTP V2 burn: token, amount, destination and depositor", () => {
  assert.deepEqual(decodeBurn(burn), { token: SEPOLIA_USDC, depositor: "0x2351a4720cac0773cf21ce7b189963fa201c92af", amount: 1_990_000n, destinationDomain: STELLAR_DOMAIN });
});

test("V2's first indexed topic is the burn token, not a nonce (V1 had the nonce first)", () => {
  const l = burnLog(burn);
  assert.equal(l.topics.length, 4);
  assert.equal("0x" + l.topics[1].slice(-40), SEPOLIA_USDC);
  assert.equal(BigInt(l.topics[3]), 1000n); // minFinalityThreshold: fast transfer
});

test("a burn of another token, to another chain, or with no event is not accepted as this one", () => {
  const otherToken = clone(burn);
  burnLog(otherToken).topics[1] = "0x" + "0".repeat(24) + "dead".repeat(10);
  assert.notEqual(decodeBurn(otherToken)?.token, SEPOLIA_USDC);
  const otherChain = clone(burn);
  const l = burnLog(otherChain);
  l.data = l.data.slice(0, 2 + 128) + (6).toString(16).padStart(64, "0") + l.data.slice(2 + 192); // Base, not Stellar
  assert.equal(decodeBurn(otherChain)?.destinationDomain, 6);
  const none = clone(burn);
  none.logs = none.logs.filter((x) => x.topics[0] !== DEPOSIT_FOR_BURN);
  assert.equal(decodeBurn(none), undefined);
  const failed = { ...clone(burn), status: "0x0" };
  assert.equal(decodeBurn(failed), undefined);
  const cut = clone(burn);
  burnLog(cut).data = "0x1234";
  assert.equal(decodeBurn(cut), undefined);
  const twice = clone(burn);
  twice.logs.push(burnLog(twice));
  assert.equal(decodeBurn(twice), undefined); // ambiguous: no answer
});

test("a real Sepolia receive: recipient, amount, nonce, and sent by Circle's Stellar contract", () => {
  assert.deepEqual(decodeReceive(mint), {
    recipient: "0x2351a4720cac0773cf21ce7b189963fa201c92af",
    token: SEPOLIA_USDC,
    amount: 2_000_000n,
    nonce: "0x19465455b01376e2be920826446e36e18b6932a569ffa88d6f41bf4123788193",
    sourceDomain: STELLAR_DOMAIN,
    sender: STELLAR_TOKEN_MESSENGER,
  });
  const noMint = clone(mint);
  noMint.logs = noMint.logs.filter((l) => l.address !== "0x8fe6b999dc680ccfdd5bf7eb0974218be2542daa");
  assert.equal(decodeReceive(noMint), undefined);
});

test("the forwarding hook names the vault, and the vault is credited exactly the net amount", () => {
  const hook = "0x00000000000000000000000000000000000000000000000000000000000000384343434f564d4f494542525636444d474b363553574e4b37364a554e50584d4241475651464b42594942365244514c4e57433346344c434a";
  assert.ok(hookNames(hook, VAULT));
  assert.ok(!hookNames(hook, "CDXSDGRZHIAQIH43JBKMZAWCK4HYB4AA34NJWPVFNMXIDR43IDI3BJRM"));
  assert.equal(creditedTo(ops, VAULT), (1_990_000n - 199n) * 10n);
  assert.equal(creditedTo(ops, "CDXSDGRZHIAQIH43JBKMZAWCK4HYB4AA34NJWPVFNMXIDR43IDI3BJRM"), 0n);
  // Another issuer's "USDC" is not Circle's.
  const fake = ops.map((o: any) => ({ asset_balance_changes: (o.asset_balance_changes ?? []).map((c: any) => ({ ...c, asset_issuer: "GFAKE" })) }));
  assert.equal(creditedTo(fake, VAULT), 0n);
});
