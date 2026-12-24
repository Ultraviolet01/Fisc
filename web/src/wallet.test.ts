import { test } from "node:test";
import assert from "node:assert/strict";
import { connectWallet, type WalletApi } from "./wallet";

const TEST = "Test SDF Network ; September 2015", MAIN = "Public Global Stellar Network ; September 2015";

/** Like the real wallet: permission is kept per network and account, and Confirm is off without it. */
function wallet(net = TEST, account = "GAAAONE1") {
  const s = { net, account, allowed: new Set<string>(), prompts: 0, signed: 0 };
  const api: WalletApi = {
    isConnected: async () => ({ isConnected: true }),
    getNetwork: async () => ({ network: "", networkPassphrase: s.net }),
    requestAccess: async () => {
      const k = s.net + s.account;
      if (!s.allowed.has(k)) { s.prompts++; s.allowed.add(k); }
      return { address: s.account };
    },
    signTransaction: async (x) => {
      if (!s.allowed.has(s.net + s.account)) return { signedTxXdr: "", signerAddress: "", error: { message: "Confirm is greyed out" } };
      s.signed++;
      return { signedTxXdr: x + "+sig", signerAddress: s.account };
    },
  };
  return { s, api };
}

test("a wallet on Main Net is told to switch before it connects, not at the first signature", async () => {
  const { s, api } = wallet(MAIN);
  await assert.rejects(connectWallet(api, TEST), /Switch it to Testnet/);
  assert.equal(s.prompts, 0);
});

test("a connected wallet signs without a second prompt; a forgotten connection is asked for again", async () => {
  const { s, api } = wallet();
  const w = await connectWallet(api, TEST);
  assert.equal((await w.signTransaction("tx")).signedTxXdr, "tx+sig");
  assert.equal(s.prompts, 1);
  s.allowed.clear();
  await w.signTransaction("tx");
  assert.deepEqual([s.prompts, s.signed], [2, 2]);
});

test("a changed account or network is named, and nothing is signed", async () => {
  const { s, api } = wallet();
  const w = await connectWallet(api, TEST);
  s.account = "GBBBTWO2";
  await assert.rejects(w.signTransaction("tx"), /GBBB…TWO2, but you connected with GAAA…ONE1/);
  s.net = MAIN;
  await assert.rejects(w.signTransaction("tx"), /another network/);
  assert.equal(s.signed, 0);
});
