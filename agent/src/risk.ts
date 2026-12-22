// Value-at-risk proofs for the risk gate (contracts/risk-gate).
//
// The gate keeps Reflector's recent prices on chain. Before the agent invests
// through it, fisc-prove (prover/) computes the VaR of the move over exactly
// those prices inside RISC Zero and makes a Groth16 proof; the gate checks the
// proof with the RISC Zero verifier on Stellar and then lets the vault send
// that amount once. These helpers match prover/core bit for bit.

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export interface Point { ts: bigint; price: bigint }

/** sha256 over (ts u64 BE, price i128 BE), oldest first: the gate's window_hash. */
export function windowHash(points: Point[]): Buffer {
  const h = createHash("sha256");
  for (const p of points) {
    const b = Buffer.alloc(24);
    b.writeBigUInt64BE(p.ts, 0);
    b.writeBigInt64BE(BigInt.asIntN(64, p.price >> 64n), 8);
    b.writeBigUInt64BE(BigInt.asUintN(64, p.price), 16);
    h.update(b);
  }
  return h.digest();
}

const floorDiv = (a: bigint, b: bigint) => (a % b === 0n || (a < 0n) === (b < 0n) ? a / b : a / b - 1n);

/** Historical-simulation VaR at 95%: the 5th-percentile loss of `amount` over every `lag`-step window. */
export function valueAtRisk(points: Point[], amount: bigint, lag: number): bigint {
  if (lag <= 0 || points.length < lag + 20) throw new Error(`need at least ${lag + 20} prices, have ${points.length}`);
  const pnl: bigint[] = [];
  for (let i = lag; i < points.length; i++) {
    const a = points[i - lag].price, b = points[i].price;
    pnl.push(floorDiv((b - a) * amount, a));
  }
  pnl.sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
  const v = -pnl[Math.floor((pnl.length * 5) / 100)];
  return v > 0n ? v : 0n;
}

/** Index of the first point not one period after the one before (see prover/core evenly_spaced), or -1. */
export function unevenAt(points: Point[]): number {
  if (points.length < 2) return -1;
  const step = points[1].ts - points[0].ts;
  if (step <= 0n) return 1;
  for (let i = 2; i < points.length; i++) if (points[i].ts - points[i - 1].ts !== step) return i;
  return -1;
}

export const withinLimit = (varAmount: bigint, amount: bigint, limitBps: number) => varAmount * 10_000n <= amount * BigInt(limitBps);

const proverBin = fileURLToPath(new URL("../../prover/target/release/fisc-prove", import.meta.url));

export interface Proof { image_id: string; journal: string; journal_digest: string; var: string; seal: string; kind: string }

// Proving and signing run in separate CI jobs (.github/workflows/agent.yml): the prover job
// holds no secrets and writes each proof it makes to FISC_PROOFS_OUT; the agent's job,
// which holds the key and has no prover toolchain, reads them from FISC_PROOFS. A proof
// is found by the exact input it proves, so it is only ever used for that window and amount.
const proverInput = (points: Point[], amount: bigint, limitBps: number, lag: number) =>
  JSON.stringify({ points: points.map((p) => ({ ts: Number(p.ts), price: p.price.toString() })), amount: amount.toString(), limit_bps: limitBps, lag });
const inputKey = (input: string) => createHash("sha256").update(input).digest("hex");
function prepared(): Record<string, Proof> {
  const f = process.env.FISC_PROOFS;
  return f && existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : {};
}
/** A proof the prover job already made for exactly this window and amount, if any. */
export function preparedFor(points: Point[], amount: bigint, limitBps: number, lag: number): Proof | undefined {
  return prepared()[inputKey(proverInput(points, amount, limitBps, lag))];
}

/** Runs fisc-prove (Groth16 needs x86_64 and Docker, or RISC Zero's groth16 component). */
export function prove(points: Point[], amount: bigint, limitBps: number, lag: number, groth16 = true): Proof {
  const text = proverInput(points, amount, limitBps, lag);
  if (process.env.FISC_PROOFS) {
    const p = prepared()[inputKey(text)];
    if (!p) throw new Error("the prover job made no proof for this price window and amount");
    return p;
  }
  if (!existsSync(proverBin)) throw new Error("build the prover first: cd prover && cargo build --release");
  const dir = mkdtempSync(join(tmpdir(), "fisc-prove-"));
  const input = join(dir, "input.json"), out = join(dir, "proof.json");
  writeFileSync(input, text);
  // The last Groth16 step runs in Docker (RISC Zero's risc0-groth16-prover image, x86_64).
  const PATH = [join(homedir(), ".risc0", "bin"), process.env.PATH].filter(Boolean).join(":");
  // Only what the prover needs: never the agent's key or any other secret in this process's environment.
  const keep = ["HOME", "TMPDIR", "DOCKER_HOST", "RUST_LOG"];
  const env: NodeJS.ProcessEnv = { PATH, RISC0_DEV_MODE: "0" };
  for (const k of keep) if (process.env[k]) env[k] = process.env[k];
  for (const [k, v] of Object.entries(process.env)) if (k.startsWith("RISC0_") && k !== "RISC0_DEV_MODE") env[k] = v;
  execFileSync(proverBin, ["prove", input, out, ...(groth16 ? ["--groth16"] : [])], { stdio: "inherit", env });
  const proof: Proof = JSON.parse(readFileSync(out, "utf8"));
  const keep2 = process.env.FISC_PROOFS_OUT;
  if (keep2) {
    const all = existsSync(keep2) ? JSON.parse(readFileSync(keep2, "utf8")) : {};
    all[inputKey(text)] = proof;
    writeFileSync(keep2, JSON.stringify(all));
  }
  return proof;
}

export const proverAvailable = () => (process.env.FISC_PROOFS ? Object.keys(prepared()).length > 0 : existsSync(proverBin));

/** The price window a recorder contract (contracts/risk-gate) holds on chain. */
export async function readWindow(prices: string): Promise<Point[]> {
  const { contract } = await import("@stellar/stellar-sdk");
  const { TESTNET } = await import("./vault.ts");
  const c = (await contract.Client.from({ contractId: prices, rpcUrl: TESTNET.rpcUrl, networkPassphrase: TESTNET.networkPassphrase })) as any;
  return ((await c.window()).result as { ts: bigint; price: bigint }[]).map((p) => ({ ts: BigInt(p.ts), price: BigInt(p.price) }));
}

/** Copy Reflector's newest prices into the recorder (contracts/risk-gate); anyone may. */
export async function recordPrices(prices: string, signer: import("@stellar/stellar-sdk").Keypair): Promise<string> {
  const { contract } = await import("@stellar/stellar-sdk");
  const { TESTNET } = await import("./vault.ts");
  const s = contract.basicNodeSigner(signer, TESTNET.networkPassphrase);
  const c = (await contract.Client.from({ contractId: prices, rpcUrl: TESTNET.rpcUrl, networkPassphrase: TESTNET.networkPassphrase, publicKey: signer.publicKey(), signTransaction: s.signTransaction })) as any;
  const tx = await c.record();
  // record() needs no one's authority: sign nothing the recorder might ask for besides.
  const { guardAuth } = await import("./authguard.ts");
  guardAuth(tx.simulationData.result.auth, prices, ["record"]);
  const sent = await tx.signAndSend();
  return sent.sendTransactionResponse?.hash ?? "";
}

export function imageId(): string {
  return execFileSync(proverBin, ["image-id"], { encoding: "utf8" }).trim();
}
