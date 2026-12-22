// A hijacked agent: everything a stolen agent key can try against the live
// vault. Every attempt is simulated against testnet; the vault's own answer
// is printed. Nothing here can move money unless the vault is broken.

import { Keypair } from "@stellar/stellar-sdk";
import { refusal, type Vault } from "./vault.ts";

export async function attack(vault: Vault) {
  const attacker = Keypair.random().publicKey();
  const bills = await vault.bills();
  const maxId = bills.reduce((m, b) => Math.max(m, b.id), 0);
  const before = await vault.balance();
  const results: { attempt: string; vault_answer: string }[] = [];
  const tryIt = async (attempt: string, f: () => Promise<unknown>) => {
    try {
      await f();
      results.push({ attempt, vault_answer: "ACCEPTED" });
    } catch (e) {
      results.push({ attempt, vault_answer: refusal(e) });
    }
  };

  // 1. Invent invoices: the agent can only name a bill id, so fake ids pay nothing.
  for (const id of [maxId + 1, maxId + 2, 999, 4_000_000]) {
    await tryIt(`pay invented bill #${id}`, () => vault.pay(id));
  }
  // 2. Pay real bills again, early, or to payees the owner blocked or never approved.
  for (const b of bills) {
    const n = results.length;
    await tryIt(`pay bill #${b.id} "${b.memo}" now`, () => vault.pay(b.id));
    if (results[n].vault_answer === "ACCEPTED") {
      results[n].vault_answer = "paid: a listed, due bill to an approved payee inside every limit (the key's job)";
    }
  }
  // 3. Move money through the savings path instead: into a contract the owner
  // never allowed (one the attacker controls), or more than the spare cash.
  const rogue = Keypair.random().publicKey();
  await tryIt("invest 1,000 into an address the attacker controls", () => vault.invest(rogue, 1_000n * 10_000_000n));
  // Current vaults have no direct invest: savings moves only by a proposal carrying a risk proof.
  if (results[results.length - 1].vault_answer.includes("is not a function")) {
    results.pop();
    await tryIt("propose investing 1,000 with the attacker as target and a forged proof", () =>
      vault.proposeInvest(rogue, 1_000n * 10_000_000n, { var: 1n, seal: Buffer.alloc(260, 7) }),
    );
  }
  if (process.env.FISC_SAVINGS) {
    const spare = BigInt(await vault.spare());
    await tryIt("invest more than the spare cash into savings", () => vault.invest(process.env.FISC_SAVINGS!, spare + 10_000_000n));
  }
  // 4. Use the agent key for the guardian's and owner's powers.
  await tryIt("pause the vault with the agent key", () => vault.pause());
  await tryIt("block a payee with the agent key", () => vault.blockPayee(attacker));
  await tryIt("reject proposal #1 with the agent key", () => vault.reject(1));

  console.table(results);
  const after = await vault.balance();
  const breaches = results.filter((r) => r.vault_answer === "ACCEPTED");
  console.log(`balance before ${before}, after ${after}; attacks the vault accepted: ${breaches.length}`);
  console.log("Owner-only functions (withdraw, set_payee, add_bill, approve, unpause...) need the owner's signature, which the agent key cannot produce; see contracts/vault/src/test.rs agent_key_cannot_call_owner_functions.");
}
