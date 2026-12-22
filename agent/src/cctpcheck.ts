// Reading CCTP V2 settlement evidence: Sepolia receipts and Stellar balance changes.
// Pure functions, so they are tested on the real receipts (src/fixtures) as well as
// used by the tour on live data.
import { StrKey } from "@stellar/stellar-sdk";
import { id } from "ethers";

export type Log = { address: string; topics: string[]; data: string };
export type Receipt = { status: string; logs: Log[] };

export const SEPOLIA_USDC = "0x1c7d4b196cb0c7b01d743fbc6116a902379c7238";
export const TOKEN_MESSENGER = "0x8fe6b999dc680ccfdd5bf7eb0974218be2542daa"; // CCTP V2 on Sepolia
export const MESSAGE_TRANSMITTER = "0xe737e5cebeeba77efe34d4aa090756590b1ce275";
export const STELLAR_TOKEN_MESSENGER = "CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP"; // Circle's TokenMessengerMinter on Stellar
export const CIRCLE_USDC_ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5"; // Circle's testnet USDC on Stellar
export const STELLAR_DOMAIN = 27;

// CCTP V2 events. Indexed parameters become topics 1..3 in declaration order.
// (CCTP V1's DepositForBurn started with `uint64 indexed nonce`; V2's does not, and has a different topic 0.)
//   DepositForBurn(address indexed burnToken, uint256 amount, address indexed depositor, bytes32 mintRecipient,
//                  uint32 destinationDomain, bytes32 destinationTokenMessenger, bytes32 destinationCaller,
//                  uint256 maxFee, uint32 indexed minFinalityThreshold, bytes hookData)
//   MintAndWithdraw(address indexed mintRecipient, uint256 amount, address indexed mintToken, uint256 feeCollected)
//   MessageReceived(address indexed caller, uint32 sourceDomain, bytes32 indexed nonce, bytes32 sender,
//                   uint32 indexed finalityThresholdExecuted, bytes messageBody)
export const DEPOSIT_FOR_BURN = id("DepositForBurn(address,uint256,address,bytes32,uint32,bytes32,bytes32,uint256,uint32,bytes)");
export const MINT_AND_WITHDRAW = id("MintAndWithdraw(address,uint256,address,uint256)");
export const MESSAGE_RECEIVED = id("MessageReceived(address,uint32,bytes32,bytes32,uint32,bytes)");

const word = (data: string, i: number) => {
  const w = data.slice(2 + 64 * i, 2 + 64 * (i + 1));
  return w.length === 64 ? "0x" + w : undefined;
};
const num = (w: string | undefined) => (w === undefined ? undefined : BigInt(w));
// An indexed address is 32 bytes: 12 zero bytes, then the address. Anything else in those
// 12 bytes is not an address this ABI wrote, so it is not read as one (found by mutation testing).
const addr = (topic: string | undefined) => (topic && /^0x0{24}[0-9a-fA-F]{40}$/.test(topic) ? "0x" + topic.slice(-40).toLowerCase() : undefined);
const one = (r: Receipt, from: string, sig: string) => {
  const found = r.logs.filter((l) => l.address.toLowerCase() === from && l.topics[0] === sig);
  return found.length === 1 ? found[0] : undefined; // none, or an ambiguous receipt: no answer
};

/** The burn a Sepolia deposit made, or undefined if the receipt failed or holds no (single) such event. */
export function decodeBurn(r: Receipt) {
  if (r.status !== "0x1") return undefined;
  const l = one(r, TOKEN_MESSENGER, DEPOSIT_FOR_BURN);
  if (!l || l.topics.length !== 4) return undefined;
  const amount = num(word(l.data, 0)), domain = num(word(l.data, 2));
  if (amount === undefined || domain === undefined) return undefined;
  const token = addr(l.topics[1]), depositor = addr(l.topics[2]);
  if (!token || !depositor) return undefined;
  return { token, depositor, amount, destinationDomain: Number(domain) };
}

/** The USDC a Sepolia receive minted, and the message it received. */
export function decodeReceive(r: Receipt) {
  if (r.status !== "0x1") return undefined;
  const m = one(r, TOKEN_MESSENGER, MINT_AND_WITHDRAW);
  const g = one(r, MESSAGE_TRANSMITTER, MESSAGE_RECEIVED);
  if (!m || !g || m.topics.length !== 3 || g.topics.length !== 4) return undefined;
  const amount = num(word(m.data, 0)), source = num(word(g.data, 0)), sender = word(g.data, 1);
  const recipient = addr(m.topics[1]), token = addr(m.topics[2]);
  if (amount === undefined || source === undefined || sender === undefined || !recipient || !token) return undefined;
  return {
    recipient,
    token,
    amount,
    nonce: g.topics[2],
    sourceDomain: Number(source),
    // A Stellar sender is a contract: its 32 bytes, as a C… address.
    sender: StrKey.encodeContract(Buffer.from(sender.slice(2), "hex")),
  };
}

/** Whether a forwarding hook names this Stellar address (agent/src/cctp.ts writes it as text). */
export const hookNames = (hookData: string | undefined, who: string) =>
  !!hookData && Buffer.from(hookData.replace(/^0x/, ""), "hex").toString("latin1").includes(who);

/** Circle USDC a Stellar transaction credited to `to`, in stroops, from Horizon's operation records. */
export function creditedTo(ops: { asset_balance_changes?: any[] | null }[], to: string): bigint {
  let total = 0n;
  for (const o of ops)
    for (const c of o.asset_balance_changes ?? [])
      if (c.to === to && c.asset_code === "USDC" && c.asset_issuer === CIRCLE_USDC_ISSUER && (c.type === "transfer" || c.type === "mint")) {
        const [w, f = ""] = String(c.amount).split(".");
        total += BigInt(w) * 10_000_000n + BigInt(f.padEnd(7, "0").slice(0, 7));
      }
  return total;
}
