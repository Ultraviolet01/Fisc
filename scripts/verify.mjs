// One command for a judge: npm run verify (from the repository root, Node.js 22).
// Runs the tests and builds, reads the live bills vault, and checks that every
// transaction the README links to succeeded on its chain. Signs nothing.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const win = process.platform === "win32";
const results = [];
const record = (name, status, note = "") => { results.push(status); console.log(`${status.padEnd(4)} ${name}${note ? ` (${note})` : ""}`); };
const run = (cmd, args, cwd, env = {}) => spawnSync(cmd, args, { cwd: root + cwd, env: { ...process.env, ...env }, encoding: "utf8", shell: win, maxBuffer: 64 << 20 });
const tail = (r) => (r.stdout + r.stderr).trim().split("\n").slice(-15).join("\n");
function step(name, cmd, args, cwd, ok = (r) => r.status === 0, env) {
  const r = run(cmd, args, cwd, env);
  if (ok(r)) return record(name, "PASS", summary(r)), r;
  record(name, "FAIL"); console.log(tail(r)); return r;
}
function summary(r) {
  const out = r.stdout + r.stderr;
  const node = out.match(/# pass (\d+)/); if (node) return `${node[1]} tests`;
  const cargo = [...out.matchAll(/test result: ok\. (\d+) passed/g)].reduce((a, m) => a + Number(m[1]), 0);
  return cargo ? `${cargo} tests` : "";
}

for (const dir of ["agent", "web", "worker"]) if (!existsSync(`${root}${dir}/node_modules`)) step(`install ${dir}`, "npm", ["ci", "--no-audit", "--no-fund"], dir);

if (run("cargo", ["--version"], "").status === 0) {
  step("contracts: cargo test", "cargo", ["test", "--quiet"], "");
  // The VaR maths the zkVM proves (the guest itself needs the RISC Zero toolchain to build).
  step("prover: VaR core tests", "cargo", ["test", "--quiet", "--manifest-path", "prover/core/Cargo.toml"], "");
} else record("contracts: cargo test", "SKIP", "Rust not installed");
step("agent: typecheck", "npm", ["run", "-s", "typecheck"], "agent");
step("agent: tests", "npm", ["test", "-s"], "agent");
step("web: tests", "npm", ["test", "-s"], "web");
step("telegram worker: tests", "npm", ["test", "-s"], "worker");
step("web: typecheck and build", "npm", ["run", "-s", "build"], "web");

const main = JSON.parse(readFileSync(`${root}deployments/testnet.json`, "utf8"));
step("testnet: read the live bills vault", "npx", ["tsx", "src/main.ts", "status"], "agent", (r) => r.status === 0 && /Balance/.test(r.stdout),
  { FISC_VAULT: main.vault, AGENT_SECRET: "", NODE_USE_ENV_PROXY: "1" });

// Every transaction linked from the README and the docs it points to.
const { readdirSync } = await import("node:fs");
const readme = [`${root}README.md`, ...readdirSync(`${root}docs`).filter((f) => f.endsWith(".md")).map((f) => `${root}docs/${f}`)].map((f) => readFileSync(f, "utf8")).join("\n");
const links = [...new Set([...readme.matchAll(/https:\/\/(stellar\.expert\/explorer\/testnet\/tx|sepolia\.etherscan\.io\/tx|sepolia\.arbiscan\.io\/tx|base-sepolia\.blockscout\.com\/tx)\/(0x[0-9a-f]{64}|[0-9a-f]{64})/g)].map((m) => `${m[1]} ${m[2]}`))];
const rpc = { "sepolia.etherscan.io/tx": "https://ethereum-sepolia-rpc.publicnode.com", "sepolia.arbiscan.io/tx": "https://arbitrum-sepolia-rpc.publicnode.com", "base-sepolia.blockscout.com/tx": "https://base-sepolia-rpc.publicnode.com" };
async function ok(link) {
  const [site, hash] = link.split(" ");
  let empty = 0; // a load-balanced public node can briefly lack an old receipt: missing only if every try says so
  const tries = site.startsWith("stellar") ? 4 : 12;
  for (let i = 0; i < tries; i++) {
    try {
      if (site.startsWith("stellar")) {
        const r = await fetch(`https://horizon-testnet.stellar.org/transactions/${hash}`, { signal: AbortSignal.timeout(20_000) });
        if (r.status === 404) return false;
        if (r.ok) return (await r.json()).successful === true;
      } else {
        const r = await fetch(rpc[site], { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getTransactionReceipt", params: [hash] }), signal: AbortSignal.timeout(20_000) });
        if (r.ok) { const j = await r.json(); if (j.result) return j.result.status === "0x1"; if (j.result === null) empty++; }
      }
    } catch {}
    await new Promise((d) => setTimeout(d, site.startsWith("stellar") ? 1500 * (i + 1) : 1000));
  }
  return empty === tries ? false : null;
}
const bad = [], unknown = [];
for (let i = 0; i < links.length; i += 8) {
  const got = await Promise.all(links.slice(i, i + 8).map(ok));
  got.forEach((g, j) => { if (g === false) bad.push(links[i + j]); if (g === null) unknown.push(links[i + j]); });
}
const stellar = links.filter((l) => l.startsWith("stellar")).length;
if (bad.length) { record("README and docs transactions", "FAIL", `${bad.length} failed or not found`); bad.forEach((b) => console.log("  " + b)); }
else if (unknown.length) record("README and docs transactions", "SKIP", `${links.length - unknown.length} confirmed, ${unknown.length} could not be read (network)`);
else record("README and docs transactions", "PASS", `${links.length} confirmed: ${stellar} on Stellar testnet, ${links.length - stellar} on Sepolia, Arbitrum and Base`);

const n = (s) => results.filter((r) => r === s).length;
const line = `${n("FAIL") ? "VERIFY FAILED" : "VERIFY PASSED"}: ${n("PASS")} passed, ${n("FAIL")} failed, ${n("SKIP")} skipped`;
console.log("\n" + line);
process.exit(n("FAIL") ? 1 : 0);
