// Bring USDC from Ethereum Sepolia into a Fisc vault on Stellar with Circle's
// CCTP: burn on Sepolia, wait for Circle's attestation, mint on Stellar.
//
// Circle's rule for Stellar: mintRecipient AND destinationCaller must both be
// the CctpForwarder contract, and the final recipient goes in hookData. Any
// other setting leaves the USDC stuck for good, so checkBurnArgs() refuses it.
//
//   npm run cctp -- burn <amount USDC> <Stellar C… or G… recipient>
//   npm run cctp -- mint <Sepolia burn tx hash>
//
// And back out: the owner withdraws USDC from the vault and burns it on Stellar
// with Circle's TokenMessengerMinter; Circle attests; anyone receives it on Sepolia.
//
//   npm run cctp -- out <amount USDC> <0x… Ethereum recipient>
//   npm run cctp -- claim <Stellar burn tx hash>

import { Contract, JsonRpcProvider, Wallet, parseUnits } from "ethers";
import { Keypair, StrKey, contract, rpc } from "@stellar/stellar-sdk";
import { readFileSync } from "node:fs";
import { TESTNET } from "./vault.ts";

/**
 * The EVM test networks Fisc moves USDC with. Circle deploys CCTP V2 at the
 * same addresses on every EVM testnet; only the domain, RPC and USDC differ.
 */
const TOKEN_MESSENGER_V2 = "0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA";
const MESSAGE_TRANSMITTER_V2 = "0xE737e5cEBEEBa77EFE34D4aa090756590b1CE275";
export const EVM_CHAINS = {
  sepolia: { name: "Ethereum Sepolia", domain: 0, rpc: "https://ethereum-sepolia-rpc.publicnode.com", usdc: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238", explorer: "https://sepolia.etherscan.io/tx/" },
  arbitrum: { name: "Arbitrum Sepolia", domain: 3, rpc: "https://arbitrum-sepolia-rpc.publicnode.com", usdc: "0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d", explorer: "https://sepolia.arbiscan.io/tx/" },
  base: { name: "Base Sepolia", domain: 6, rpc: "https://base-sepolia-rpc.publicnode.com", usdc: "0x036CbD53842c5426634e7929541eC2318f3dCF7e", explorer: "https://base-sepolia.blockscout.com/tx/" },
} as const;
export type EvmChain = keyof typeof EVM_CHAINS;
export function chain(name: string) {
  const c = (EVM_CHAINS as Record<string, (typeof EVM_CHAINS)[EvmChain]>)[name];
  if (!c) throw new Error(`unknown network ${name}; use ${Object.keys(EVM_CHAINS).join(", ")}`);
  return { ...c, tokenMessenger: TOKEN_MESSENGER_V2, messageTransmitter: MESSAGE_TRANSMITTER_V2 };
}
export const SEPOLIA = chain("sepolia");
export const STELLAR_CCTP = {
  domain: 27,
  forwarder: "CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ",
  tokenMessengerMinter: "CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP",
  usdc: "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA",
};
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
/**
 * Fast transfer: Circle attests in seconds instead of waiting ~15-20 minutes
 * for the EVM chain to finalise, for a fee in basis points. maxFee caps it:
 * Circle charges what it needs up to the cap, and refuses rather than overpay.
 */
export const FAST = 1000;
export const STANDARD = 2000;
export function feeCap(amount: bigint, bps: number): bigint {
  const tenths = BigInt(Math.ceil(bps * 10)); // basis points to a tenth
  const cap = (amount * tenths + 99_999n) / 100_000n; // round up
  if (cap >= amount) throw new Error("fee would take the whole transfer");
  return cap;
}

/** Circle's current minimum fast-transfer fee, in basis points, plus a margin. */
export async function fastFeeBps(fromDomain: number, toDomain: number, margin = 1): Promise<number> {
  const r = await fetch(`${IRIS}/v2/burn/USDC/fees/${fromDomain}/${toDomain}`);
  if (!r.ok) throw new Error(`fee lookup failed: ${r.status}`);
  const fast = (await r.json()).find((f: { finalityThreshold: number }) => f.finalityThreshold === FAST);
  if (!fast) throw new Error("Circle offers no fast transfer on this route");
  return fast.minimumFee + margin;
}

export function burnArgs(amount: bigint, recipient: string, from: EvmChain = "sepolia", feeBps?: number) {
  const forwarder = contractToBytes32(STELLAR_CCTP.forwarder);
  const a = {
    amount, destinationDomain: STELLAR_CCTP.domain, mintRecipient: forwarder, burnToken: chain(from).usdc,
    destinationCaller: forwarder,
    maxFee: feeBps === undefined ? 0n : feeCap(amount, feeBps),
    minFinalityThreshold: feeBps === undefined ? STANDARD : FAST, hookData: forwarderHookData(recipient),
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

/**
 * Arguments for deposit_for_burn on Stellar, to an Ethereum address. Stellar
 * USDC has 7 decimals and CCTP messages 6: Circle burns only down to the sixth,
 * so we refuse amounts with a seventh digit rather than leave dust behind.
 * destination_caller is zero, so anyone may relay the message on Ethereum.
 */
/** "1.5" to Stellar's 7-decimal units, exactly: no floating point, nothing rounded. */
export const stellarUnits = (amountUsdc: string) => parseUnits(amountUsdc, 7);

export function exportArgs(amount7: bigint, evmRecipient: string, to: EvmChain = "sepolia") {
  if (!/^0x[0-9a-fA-F]{40}$/.test(evmRecipient)) throw new Error(`not an Ethereum address: ${evmRecipient}`);
  if (amount7 <= 0n) throw new Error("amount must be positive");
  if (amount7 % 10n !== 0n) throw new Error("Stellar USDC burns only to 6 decimals; drop the 7th");
  return {
    amount: amount7,
    destination_domain: chain(to).domain,
    mint_recipient: Buffer.concat([Buffer.alloc(12), Buffer.from(evmRecipient.slice(2), "hex")]),
    burn_token: STELLAR_CCTP.usdc,
    destination_caller: Buffer.alloc(32),
    max_fee: 0n,
    min_finality_threshold: 2000,
  };
}

async function attestation(domain: number, txHash: string) {
  for (let i = 0; i < 180; i++) {
    const r = await fetch(`${IRIS}/v2/messages/${domain}?transactionHash=${txHash}`);
    if (r.ok) {
      const m = (await r.json()).messages?.[0];
      if (m?.status === "complete") return m as { message: string; attestation: string };
      if (i % 6 === 0) console.log(`attestation: ${m?.status ?? "not seen yet"}`);
    }
    await new Promise((res) => setTimeout(res, 20_000));
  }
  throw new Error("no attestation after an hour");
}

/** The vault's owner takes USDC out of the USDC vault and burns it for an Ethereum address. */
export async function out(to: EvmChain, amountUsdc: string, evmRecipient: string, ownerSecret: string, vaultId: string) {
  const owner = Keypair.fromSecret(ownerSecret);
  const amount = stellarUnits(amountUsdc);
  const a = exportArgs(amount, evmRecipient, to);
  const s = contract.basicNodeSigner(owner, TESTNET.networkPassphrase);
  const opts = { rpcUrl: TESTNET.rpcUrl, networkPassphrase: TESTNET.networkPassphrase, publicKey: owner.publicKey(), signTransaction: s.signTransaction };
  const vault: any = await contract.Client.from({ contractId: vaultId, ...opts });
  if (!process.env.CCTP_SKIP_WITHDRAW) {
    const w = await (await vault.withdraw({ to: owner.publicKey(), amount })).signAndSend();
    console.log(`withdraw ${w.sendTransactionResponse?.hash}`);
  }
  // Circle's contract pulls the USDC with an allowance, as on Ethereum.
  const usdc: any = await contract.Client.from({ contractId: STELLAR_CCTP.usdc, ...opts });
  const ledger = (await new rpc.Server(TESTNET.rpcUrl).getLatestLedger()).sequence;
  const ap = await (await usdc.approve({ from: owner.publicKey(), spender: STELLAR_CCTP.tokenMessengerMinter, amount, expiration_ledger: ledger + 1000 })).signAndSend();
  console.log(`approve ${ap.sendTransactionResponse?.hash}`);
  const tmm: any = await contract.Client.from({ contractId: STELLAR_CCTP.tokenMessengerMinter, ...opts });
  const b = await (await tmm.deposit_for_burn({ caller: owner.publicKey(), ...a })).signAndSend();
  const hash = b.sendTransactionResponse?.hash as string;
  console.log(`burn ${hash} https://stellar.expert/explorer/testnet/tx/${hash}`);
  return hash;
}

/** Wait for Circle's attestation of a Stellar burn, then receive the USDC on Sepolia. */
export async function claim(to: EvmChain, stellarTx: string) {
  const c = chain(to);
  const msg = await attestation(STELLAR_CCTP.domain, stellarTx);
  const wallet = new Wallet(evmKey(), new JsonRpcProvider(c.rpc));
  const mt = new Contract(c.messageTransmitter, ["function receiveMessage(bytes,bytes) returns (bool)"], wallet);
  const tx = await mt.receiveMessage(msg.message, msg.attestation);
  console.log(`receive on ${c.name} ${tx.hash} ${c.explorer}${tx.hash}`);
  await tx.wait();
  return tx.hash as string;
}

function evmKey(): string {
  if (process.env.EVM_SECRET) return process.env.EVM_SECRET;
  return JSON.parse(readFileSync(new URL("../.fisc-keys.json", import.meta.url), "utf8"))["fisc-evm"];
}

export async function burn(from: EvmChain, amountUsdc: string, recipient: string) {
  const c = chain(from);
  const wallet = new Wallet(evmKey(), new JsonRpcProvider(c.rpc));
  const amount = parseUnits(amountUsdc, 6);
  const bps = process.env.CCTP_STANDARD ? undefined : await fastFeeBps(c.domain, STELLAR_CCTP.domain);
  const a = burnArgs(amount, recipient, from, bps);
  console.log(bps === undefined ? "standard transfer (free, waits for finality)" : `fast transfer: fee up to ${Number(a.maxFee) / 1e6} USDC (${bps} bp cap)`);
  const usdc = new Contract(c.usdc, ["function approve(address,uint256) returns (bool)", "function allowance(address,address) view returns (uint256)"], wallet);
  if ((await usdc.allowance(wallet.address, c.tokenMessenger)) < a.amount) {
    const ap = await usdc.approve(c.tokenMessenger, a.amount);
    console.log(`approve ${ap.hash}`);
    await ap.wait();
  }
  const tm = new Contract(c.tokenMessenger, ["function depositForBurnWithHook(uint256,uint32,bytes32,address,bytes32,uint256,uint32,bytes)"], wallet);
  const tx = await tm.depositForBurnWithHook(a.amount, a.destinationDomain, a.mintRecipient, a.burnToken, a.destinationCaller, a.maxFee, a.minFinalityThreshold, a.hookData);
  console.log(`burn on ${c.name} ${tx.hash} ${c.explorer}${tx.hash}`);
  await tx.wait();
  return tx.hash as string;
}

/** Wait for Circle's attestation, then mint on Stellar through the forwarder. */
export async function mint(from: EvmChain, burnTx: string, payerSecret: string) {
  let msg: { message: string; attestation: string; status: string } | undefined;
  for (let i = 0; i < 720; i++) {
    const r = await fetch(`${IRIS}/v2/messages/${chain(from).domain}?transactionHash=${burnTx}`);
    if (r.ok) {
      const m = (await r.json()).messages?.[0];
      if (m?.status === "complete") { msg = m; break; }
      if (i % 6 === 0) console.log(`attestation: ${m?.status ?? "not seen yet"}`);
    }
    await new Promise((res) => setTimeout(res, 5_000));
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
  // The network comes first; it may be left out for Ethereum Sepolia.
  let [cmd, ...rest] = process.argv.slice(2);
  const net = (rest[0] in EVM_CHAINS ? rest.shift() : "sepolia") as EvmChain;
  const [a, b] = rest;
  if (cmd === "burn") await burn(net, a, b);
  else if (cmd === "mint") await mint(net, a, process.env.FEE_PAYER_SECRET!);
  else if (cmd === "out") {
    const v = JSON.parse(readFileSync(new URL("../../deployments/testnet-usdc.json", import.meta.url), "utf8")).vault;
    await out(net, a, b, process.env.FEE_PAYER_SECRET!, v);
  } else if (cmd === "claim") await claim(net, a);
  else console.log("cctp burn|mint|out|claim [sepolia|arbitrum|base] ...");
}
