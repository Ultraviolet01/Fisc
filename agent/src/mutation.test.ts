// Mutation tests: start from evidence that is accepted (the real CCTP receipts of the
// bills vault's round trip, a valid signing request, a prepared proof), change exactly
// one thing an attacker or a faulty service could change, and require that the result
// is never accepted as the original. Seeded, so a failure replays.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { Address, StrKey, xdr } from "@stellar/stellar-sdk";
import { creditedTo, decodeBurn, decodeReceive, hookNames, DEPOSIT_FOR_BURN, MINT_AND_WITHDRAW, MESSAGE_RECEIVED, TOKEN_MESSENGER, MESSAGE_TRANSMITTER, type Receipt } from "./cctpcheck.ts";
import { guardAuth } from "./authguard.ts";
import { preparedFor, type Point, type Proof } from "./risk.ts";

let seed = 0x4d555441; // "MUTA"
const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
const int = (n: number) => Math.floor(rnd() * n);
const pick = <T,>(a: readonly T[]) => a[int(a.length)];
const fx = (n: string) => JSON.parse(readFileSync(new URL(`./fixtures/${n}`, import.meta.url), "utf8"));
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));

/** Change one hex digit of a 0x string inside [from, to) (hex digits after 0x). */
function flip(s: string, from = 0, to = s.length - 2): string {
  const i = 2 + from + int(to - from);
  const c = s[i];
  const d = "0123456789abcdef"[(parseInt(c, 16) + 1 + int(15)) % 16];
  return s.slice(0, i) + d + s.slice(i + 1);
}

// ---------- CCTP: the Sepolia burn ----------

const burn: Receipt = fx("cctp-sepolia-burn.json");
const mint: Receipt = fx("cctp-sepolia-mint.json");
const ops = fx("cctp-stellar-mint-ops.json");
const VAULT = "CCCOVMOIEBRV6DMGK65SWNK76JUNPXMBAGVQFKBYIB6RDQLNWC3F4LCJ";
const ev = (r: Receipt, sig: string) => r.logs.find((l) => l.topics[0] === sig)!;

test("mutation: one changed field in the burn's checked evidence is never read as the same burn (3,000 mutants)", () => {
  const original = decodeBurn(burn)!;
  const sites: [string, (r: Receipt) => void][] = [
    ["status", (r) => { r.status = pick(["0x0", "0x", "0x2", "0x01"]); }],
    ["emitting contract", (r) => { const l = ev(r, DEPOSIT_FOR_BURN); l.address = flip(l.address); }],
    ["event signature", (r) => { const l = ev(r, DEPOSIT_FOR_BURN); l.topics[0] = flip(l.topics[0]); }],
    ["burn token", (r) => { const l = ev(r, DEPOSIT_FOR_BURN); l.topics[1] = flip(l.topics[1]); }],
    ["depositor", (r) => { const l = ev(r, DEPOSIT_FOR_BURN); l.topics[2] = flip(l.topics[2]); }],
    ["amount", (r) => { const l = ev(r, DEPOSIT_FOR_BURN); l.data = flip(l.data, 0, 64); }],
    ["destination domain", (r) => { const l = ev(r, DEPOSIT_FOR_BURN); l.data = flip(l.data, 128, 192); }],
    ["the event twice", (r) => { r.logs.push(clone(ev(r, DEPOSIT_FOR_BURN))); }],
    ["the event dropped", (r) => { r.logs = r.logs.filter((l) => l.topics[0] !== DEPOSIT_FOR_BURN); }],
    ["a topic dropped", (r) => { ev(r, DEPOSIT_FOR_BURN).topics.pop(); }],
    ["data cut short", (r) => { const l = ev(r, DEPOSIT_FOR_BURN); l.data = l.data.slice(0, 2 + int(192)); }],
  ];
  for (let i = 0; i < 3_000; i++) {
    const [name, mutate] = pick(sites);
    const r = clone(burn);
    mutate(r);
    assert.notDeepEqual(decodeBurn(r), original, `mutant ${i}: ${name}`);
  }
});

test("mutation: changes outside the burn event leave the burn as it was (the check is not brittle)", () => {
  const original = decodeBurn(burn)!;
  for (let i = 0; i < 500; i++) {
    const r = clone(burn);
    const others = r.logs.filter((l) => l.topics[0] !== DEPOSIT_FOR_BURN);
    const l = pick(others);
    if (rnd() < 0.5) l.data = flip(l.data); else l.topics[int(l.topics.length)] = flip(l.topics[0]);
    assert.deepEqual(decodeBurn(r), original, `mutant ${i}`);
  }
});

// ---------- CCTP: the Sepolia mint ----------

test("mutation: one changed field in the mint's checked evidence is never read as the same mint (3,000 mutants)", () => {
  const original = decodeReceive(mint)!;
  const sites: [string, (r: Receipt) => void][] = [
    ["status", (r) => { r.status = "0x0"; }],
    ["minting contract", (r) => { const l = ev(r, MINT_AND_WITHDRAW); l.address = flip(l.address); }],
    ["receiving contract", (r) => { const l = ev(r, MESSAGE_RECEIVED); l.address = flip(l.address); }],
    ["mint signature", (r) => { const l = ev(r, MINT_AND_WITHDRAW); l.topics[0] = flip(l.topics[0]); }],
    ["recipient", (r) => { const l = ev(r, MINT_AND_WITHDRAW); l.topics[1] = flip(l.topics[1]); }],
    ["minted token", (r) => { const l = ev(r, MINT_AND_WITHDRAW); l.topics[2] = flip(l.topics[2]); }],
    ["amount", (r) => { const l = ev(r, MINT_AND_WITHDRAW); l.data = flip(l.data, 0, 64); }],
    ["message nonce", (r) => { const l = ev(r, MESSAGE_RECEIVED); l.topics[2] = flip(l.topics[2]); }],
    ["source domain", (r) => { const l = ev(r, MESSAGE_RECEIVED); l.data = flip(l.data, 0, 64); }],
    ["sender", (r) => { const l = ev(r, MESSAGE_RECEIVED); l.data = flip(l.data, 64, 128); }],
    ["the mint twice", (r) => { r.logs.push(clone(ev(r, MINT_AND_WITHDRAW))); }],
    ["the message dropped", (r) => { r.logs = r.logs.filter((l) => l.topics[0] !== MESSAGE_RECEIVED); }],
  ];
  for (let i = 0; i < 3_000; i++) {
    const [name, mutate] = pick(sites);
    const r = clone(mint);
    mutate(r);
    assert.notDeepEqual(decodeReceive(r), original, `mutant ${i}: ${name}`);
  }
});

// ---------- CCTP: what reached the vault on Stellar ----------

test("mutation: a changed credit (recipient, asset, issuer, kind or amount) never counts as the vault's USDC (2,000 mutants)", () => {
  const original = creditedTo(ops, VAULT);
  assert.ok(original > 0n);
  const fields: [string, (c: any) => void][] = [
    ["recipient", (c) => { c.to = StrKey.encodeContract(Buffer.from(Array.from({ length: 32 }, () => int(256)))); }],
    ["asset code", (c) => { c.asset_code = pick(["USDC2", "USDT", "usdc", "USDCALLCCTP", "EURC"]); }],
    ["issuer", (c) => { c.asset_issuer = c.asset_issuer.slice(0, 1 + int(54)) + pick(["A", "B", "Z", "7"]) + c.asset_issuer.slice(56); }],
    ["kind", (c) => { c.type = pick(["burn", "clawback", "approve"]); }],
    ["amount", (c) => { c.amount = (Number(c.amount) + pick([-1, 1]) * (1 + int(100)) / 1e7).toFixed(7); }],
  ];
  for (let i = 0; i < 2_000; i++) {
    const o = clone(ops);
    const credits = o.flatMap((x: any) => (x.asset_balance_changes ?? []).filter((c: any) => c.to === VAULT && c.asset_code === "USDC"));
    const c = pick(credits);
    const [name, mutate] = pick(fields);
    const before = JSON.stringify(c);
    mutate(c);
    if (JSON.stringify(c) === before) continue; // the mutation picked the same value
    assert.notEqual(creditedTo(o, VAULT), original, `mutant ${i}: ${name}`);
  }
});

test("mutation: a forwarding hook naming any other address does not name the vault", () => {
  const hook = (who: string) => "0x" + Buffer.from(`cctp-forward:${who}`, "latin1").toString("hex");
  assert.ok(hookNames(hook(VAULT), VAULT));
  for (let i = 0; i < 2_000; i++) {
    const j = int(56);
    const other = VAULT.slice(0, j) + pick([..."ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"].filter((c) => c !== VAULT[j])) + VAULT.slice(j + 1);
    assert.equal(hookNames(hook(other), VAULT), false, `mutant ${i}: ${other}`);
  }
});

// ---------- what the agent will sign ----------

const XLM = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
const OTHER = StrKey.encodeContract(Buffer.alloc(32, 7));
const FNS = ["pay", "propose", "record", "transfer", "withdraw", "set_agent"];
type Tree = { contract: string; fn: string; subs: Tree[] };
const inv = (t: Tree): xdr.SorobanAuthorizedInvocation =>
  new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({ contractAddress: new Address(t.contract).toScAddress(), functionName: t.fn, args: [] }),
    ),
    subInvocations: t.subs.map(inv),
  });
const entry = (t: Tree) => new xdr.SorobanAuthorizationEntry({ credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(), rootInvocation: inv(t) });
const tree = (depth: number): Tree => ({
  contract: rnd() < 0.6 ? VAULT : pick([XLM, OTHER]),
  fn: pick(FNS),
  subs: depth > 0 && rnd() < 0.3 ? Array.from({ length: 1 + int(2) }, () => tree(depth - 1)) : [],
});

test("fuzz: the agent signs a request only if every authorisation is one allowed call to its own vault (5,000 requests)", () => {
  for (let i = 0; i < 5_000; i++) {
    const trees = Array.from({ length: int(4) }, () => tree(3));
    const allowed = rnd() < 0.5 ? undefined : ["pay", "propose", "record"];
    // The rule, stated independently of the guard's code.
    const safe = trees.every((t) => t.contract === VAULT && t.subs.length === 0 && (!allowed || allowed.includes(t.fn)));
    let signed = true;
    try { guardAuth(trees.map(entry), VAULT, allowed); } catch { signed = false; }
    assert.equal(signed, safe, `request ${i}: ${JSON.stringify(trees)} allowed ${allowed}`);
  }
});

// ---------- proofs prepared by the keyless job ----------

test("mutation: a prepared proof is never used for a window or amount it was not made for (2,000 mutants)", () => {
  const dir = mkdtempSync(join(tmpdir(), "fisc-proofs-"));
  const points: Point[] = Array.from({ length: 48 }, (_, i) => ({ ts: 1_797_900_000n + BigInt(i) * 300n, price: 15_000_000_000_000n + BigInt(i * 7_919) }));
  const [amount, bps, lag] = [1_000_000_000n, 50, 12];
  const proof: Proof = { image_id: "11".repeat(32), journal: "22", journal_digest: "33".repeat(32), var: "295627", seal: "44", kind: "groth16" };
  // Write the file the prover job would, keyed by its own input encoding.
  const file = join(dir, "proofs.json");
  const input = JSON.stringify({ points: points.map((p) => ({ ts: Number(p.ts), price: p.price.toString() })), amount: amount.toString(), limit_bps: bps, lag });
  writeFileSync(file, JSON.stringify({ [createHash("sha256").update(input).digest("hex")]: proof }));
  process.env.FISC_PROOFS = file;
  try {
    assert.deepEqual(preparedFor(points, amount, bps, lag), proof);
    for (let i = 0; i < 2_000; i++) {
      const p = points.map((x) => ({ ...x }));
      let [a, b, l] = [amount, bps, lag];
      const site = int(7);
      if (site === 0) p[int(p.length)].price += pick([-1n, 1n]) * (1n + BigInt(int(1000)));
      if (site === 1) p[int(p.length)].ts += pick([-1n, 1n]);
      if (site === 2) p.splice(int(p.length), 1);
      if (site === 3) p.push({ ts: p.at(-1)!.ts + 300n, price: p.at(-1)!.price });
      if (site === 4) a += pick([-1n, 1n]) * (1n + BigInt(int(10_000)));
      if (site === 5) b += pick([-1, 1]) * (1 + int(40));
      if (site === 6) l += pick([-1, 1]);
      assert.equal(preparedFor(p, a, b, l), undefined, `mutant ${i}: site ${site}`);
    }
  } finally {
    delete process.env.FISC_PROOFS;
  }
});
