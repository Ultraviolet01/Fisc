// Bring USDC from Ethereum Sepolia into a Fisc vault on Stellar with Circle's
// CCTP: burn on Sepolia, wait for Circle's attestation, mint on Stellar.
//
// Circle's rule for Stellar: mintRecipient AND destinationCaller must both be
// the CctpForwarder contract, and the final recipient goes in hookData. Any
// other setting leaves the USDC stuck for good, so checkBurnArgs() refuses it.
//
//   npm run cctp -- burn <amount USDC> <Stellar C… or G… recipient>
//   npm run cctp -- mint <Sepolia burn tx hash>

import { Contract, JsonRpcProvider, Wallet, parseUnits } from "ethers";
import { Keypair, StrKey, contract, rpc } from "@stellar/stellar-sdk";
import { readFileSync } from "node:fs";
import { TESTNET } from "./vault.ts";

export const SEPOLIA = {
  rpc: process.env.SEPOLIA_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com",
  domain: 0,
  usdc: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238",
  tokenMessenger: "0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA", // TokenMessengerV2
};
export const STELLAR_CCTP = { domain: 27, forwarder: "CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ" };
const IRIS = "https://iris-api-sandbox.circle.com";

/** Circle's hook layout: 24 zero bytes, u32 version 0, u32 length, strkey as UTF-8. */
export function forwarderHookData(recipient: string): string {
  if (!StrKey.isValidEd25519PublicKey(recipient) && !StrKey.isValidContract(recipient) && !StrKey.isValidMed25519PublicKey(recipient)) {
    throw new Error(`not a Stellar G…, C… or M… address: ${recipient}`);
  }
  const r = Buffer.from(recipient, "utf8");
  const h = Buffer.alloc(32 + r.length);
  h.writeUInt32BE(0, 24);
  h.writeUInt32BE(r.length, 28);
  r.copy(h, 32);
  return "0x" + h.toString("hex");
}

export const contractToBytes32 = (c: string) => "0x" + Buffer.from(StrKey.decodeContract(c)).toString("hex");

/** The arguments for depositForBurnWithHook, checked against Circle's rule. */
export function burnArgs(amount: bigint, recipient: string) {
  const forwarder = contractToBytes32(STELLAR_CCTP.forwarder);
  const a = {
    amount, destinationDomain: STELLAR_CCTP.domain, mintRecipient: forwarder, burnToken: SEPOLIA.usdc,
    destinationCaller: forwarder, maxFee: 0n, minFinalityThreshold: 2000, hookData: forwarderHookData(recipient),
  };
  checkBurnArgs(a, recipient);
  return a;
}

export function checkBurnArgs(a: ReturnType<typeof burnArgsUnchecked>, recipient: string): void {
  const f = contractToBytes32(STELLAR_CCTP.forwarder);
  if (a.destinationDomain !== 27) throw new Error("destination is not Stellar");
  if (a.mintRecipient !== f || a.destinationCaller !== f) throw new Error("mintRecipient and destinationCaller must both be the CctpForwarder");
  if (a.hookData !== forwarderHookData(recipient)) throw new Error("hookData does not name the recipient");
  if (a.amount <= 0n) throw new Error("amount must be positive");
}
function burnArgsUnchecked() {
  return { amount: 0n, destinationDomain: 0, mintRecipient: "", burnToken: "", destinationCaller: "", maxFee: 0n, minFinalityThreshold: 0, hookData: "" };
}

function evmKey(): string {
  if (process.env.EVM_SECRET) return process.env.EVM_SECRET;
  return JSON.parse(readFileSync(new URL("../.fisc-keys.json", import.meta.url), "utf8"))["fisc-evm"];
}

export async function burn(amountUsdc: string, recipient: string) {
  const wallet = new Wallet(evmKey(), new JsonRpcProvider(SEPOLIA.rpc));
  const a = burnArgs(parseUnits(amountUsdc, 6), recipient);
  const usdc = new Contract(SEPOLIA.usdc, ["function approve(address,uint256) returns (bool)", "function allowance(address,address) view returns (uint256)"], wallet);
  if ((await usdc.allowance(wallet.address, SEPOLIA.tokenMessenger)) < a.amount) {
    const ap = await usdc.approve(SEPOLIA.tokenMessenger, a.amount);
    console.log(`approve ${ap.hash}`);
    await ap.wait();
  }
  const tm = new Contract(SEPOLIA.tokenMessenger, ["function depositForBurnWithHook(uint256,uint32,bytes32,address,bytes32,uint256,uint32,bytes)"], wallet);
  const tx = await tm.depositForBurnWithHook(a.amount, a.destinationDomain, a.mintRecipient, a.burnToken, a.destinationCaller, a.maxFee, a.minFinalityThreshold, a.hookData);
  console.log(`burn ${tx.hash} https://sepolia.etherscan.io/tx/${tx.hash}`);
  await tx.wait();
  return tx.hash as string;
}

/** Wait for Circle's attestation, then mint on Stellar through the forwarder. */
export async function mint(burnTx: string, payerSecret: string) {
  let msg: { message: string; attestation: string; status: string } | undefined;
  for (let i = 0; i < 180; i++) {
    const r = await fetch(`${IRIS}/v2/messages/${SEPOLIA.domain}?transactionHash=${burnTx}`);
    if (r.ok) {
      const m = (await r.json()).messages?.[0];
      if (m?.status === "complete") { msg = m; break; }
      if (i % 6 === 0) console.log(`attestation: ${m?.status ?? "not seen yet"}`);
    }
    await new Promise((res) => setTimeout(res, 20_000));
  }
  if (!msg) throw new Error("no attestation after an hour");
  const payer = Keypair.fromSecret(payerSecret);
  const s = contract.basicNodeSigner(payer, TESTNET.networkPassphrase);
  const fwd: any = await contract.Client.from({
    contractId: STELLAR_CCTP.forwarder, rpcUrl: TESTNET.rpcUrl, networkPassphrase: TESTNET.networkPassphrase,
    publicKey: payer.publicKey(), signTransaction: s.signTransaction, server: new rpc.Server(TESTNET.rpcUrl),
  });
  const tx = await fwd.mint_and_forward({ message: Buffer.from(msg.message.slice(2), "hex"), attestation: Buffer.from(msg.attestation.slice(2), "hex") });
  const sent = await tx.signAndSend();
  const hash = sent.sendTransactionResponse?.hash;
  console.log(`mint ${hash} https://stellar.expert/explorer/testnet/tx/${hash}`);
  return hash;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [cmd, a, b] = process.argv.slice(2);
  if (cmd === "burn") await burn(a, b);
  else if (cmd === "mint") await mint(a, process.env.FEE_PAYER_SECRET!);
  else console.log("cctp burn <amount> <recipient> | cctp mint <burn tx>");
}
