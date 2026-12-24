// npm run verify-wasm: the contracts on testnet are the code in this repository.
//
//   1. Rebuild every commit named in deployments/code.json, in a clean checkout, with the
//      recorded Rust and Stellar CLI versions, and compare SHA-256 hashes.
//   2. Rebuild today's source: it must still give the code new vaults are created from.
//   3. Read the code hash of every contract in deployments/, and of every vault in the on-chain
//      register (founders' vaults too), from the chain: each must be one of those builds.
//
// Needs rustup, the Stellar CLI and the repository's full git history. No keys; signs nothing.

import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registeredVaults } from "./registry.ts";
import { codeHash } from "./vault.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const json = (f: string) => JSON.parse(readFileSync(join(root, "deployments", f), "utf8"));
const code: {
  toolchain: { rust: string; target: string; stellar_cli: string };
  builds: { crate: string; commit: string; wasm: string; note: string }[];
  not_ours: { wasm: string; contract: string; what: string }[];
} = json("code.json");
const main = json("testnet.json");
const sha = (f: string) => createHash("sha256").update(readFileSync(f)).digest("hex");
let failed = 0;
const check = (ok: boolean, what: string) => {
  console.log(`  ${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failed++;
};

const cli = execFileSync("stellar", ["--version"], { encoding: "utf8" }).split("\n")[0].replace("stellar ", "");
check(cli === code.toolchain.stellar_cli, `Stellar CLI ${cli} (its version is written into each contract, so it must match)`);
const { rust, target } = code.toolchain;
execFileSync("rustup", ["toolchain", "install", rust, "--profile", "minimal", "--target", target, "--no-self-update"], { stdio: "ignore" });

const work = mkdtempSync(join(tmpdir(), "fisc-wasm-"));
const git = (...a: string[]) => execFileSync("git", a, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
/** Build these crates at a commit in a separate checkout; returns each one's hash. */
function build(commit: string, crates: string[]): Map<string, string> {
  const src = join(work, "src"), out = join(work, "target");
  if (existsSync(src)) execFileSync("git", ["checkout", "-qf", commit], { cwd: src });
  else git("worktree", "add", "-q", "--detach", src, commit);
  const release = join(out, target, "release");
  if (existsSync(release)) for (const f of readdirSync(release)) if (f.endsWith(".wasm")) rmSync(join(release, f)); // never read a previous commit's file
  execFileSync("stellar", ["contract", "build", "--locked"], { cwd: src, env: { ...process.env, CARGO_TARGET_DIR: out, RUSTUP_TOOLCHAIN: rust }, stdio: ["ignore", "ignore", "pipe"], maxBuffer: 1 << 28 });
  return new Map(crates.map((c) => [c, sha(join(release, `${c}.wasm`))]));
}

const reproduced = new Set<string>();
try {
  console.log(`\n1. Each recorded commit, rebuilt with Rust ${rust}`);
  for (const commit of new Set(code.builds.map((b) => b.commit))) {
    const want = code.builds.filter((b) => b.commit === commit);
    const got = build(commit, want.map((b) => b.crate));
    for (const b of want) {
      const h = got.get(b.crate)!;
      check(h === b.wasm, `${commit} ${b.crate} gives ${h.slice(0, 8)}…: ${b.note}`);
      if (h === b.wasm) reproduced.add(h);
    }
  }
  console.log("\n2. Today's source");
  const current = code.builds.filter((b) => b.note.startsWith("current"));
  const now = build(git("rev-parse", "HEAD"), current.map((b) => b.crate));
  for (const b of current) check(now.get(b.crate) === b.wasm, `${b.crate} still builds to the deployed ${b.wasm.slice(0, 8)}…`);
  check(now.get("fisc_vault") === main.new_vault_wasm_hash, "new vaults are created from it");
} finally {
  try { git("worktree", "remove", "--force", join(work, "src")); } catch {}
  rmSync(work, { recursive: true, force: true });
}
for (const h of main.known_vault_wasm as string[]) check(reproduced.has(h), `the agent serves vault code ${h.slice(0, 8)}…, and it was rebuilt above`);

console.log("\n3. What runs on testnet, read from the chain");
const where = new Map<string, string>();
const walk = (o: unknown, at: string) => {
  if (typeof o === "string") { if (/^C[A-Z2-7]{55}$/.test(o) && !where.has(o)) where.set(o, at); }
  else if (o && typeof o === "object") for (const [k, v] of Object.entries(o)) walk(v, `${at}.${k}`);
};
for (const f of readdirSync(join(root, "deployments"))) if (f !== "code.json") walk(json(f), f.replace(".json", ""));
for (const v of await registeredVaults()) if (!where.has(v)) where.set(v, "the on-chain register");
const theirs = new Map(code.not_ours.map((c) => [c.contract, c]));
for (const c of theirs.keys()) if (!where.has(c)) where.set(c, "code.json");
const read = await Promise.all([...where].map(async ([id, at]) => {
  for (let i = 0; ; i++) {
    try { return { id, at, hash: await codeHash(id) }; } catch (e) {
      const why = (e as Error).message;
      if (why === "not a Wasm contract") return { id, at, token: true };
      if (i === 3) return { id, at, why };
      await new Promise((r) => setTimeout(r, 1000 * (i + 1)));
    }
  }
}));
for (const r of read) {
  const name = `${r.id.slice(0, 6)}…${r.id.slice(-4)} (${r.at})`;
  const other = theirs.get(r.id);
  if (r.token) console.log(`       ${name} is a Stellar asset: no code of its own`);
  else if (!r.hash) check(false, `${name} could not be read: ${r.why}`);
  else if (other) check(r.hash === other.wasm, `${name} is ${other.what}, not ours: still ${r.hash.slice(0, 8)}…`);
  else check(reproduced.has(r.hash), `${name} runs ${r.hash.slice(0, 8)}…, rebuilt above`);
}
const blend = code.not_ours.find((c) => c.what.startsWith("Blend"))!;
check(sha(join(root, "contracts/blend-adapter/testdata/blend/pool.wasm")) === blend.wasm, "the Blend pool in the failure tests is the pool Fisc lends to");

console.log(failed ? `\nWASM CHECK FAILED: ${failed} check(s) did not hold` : "\nWASM CHECK PASSED: every Fisc contract on testnet is code from this repository");
process.exitCode = failed ? 1 : 0;
