import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair, StrKey, scValToNative } from "@stellar/stellar-sdk";
import { multiSignature } from "./multisig.ts";

test("signatures are sorted by public key and each one verifies", () => {
  const keys = [Keypair.random(), Keypair.random(), Keypair.random()];
  const payload = new Uint8Array(32).fill(7);
  const sigs = scValToNative(multiSignature(keys, payload)) as { public_key: Buffer; signature: Buffer }[];
  assert.equal(sigs.length, 3);
  for (let i = 1; i < sigs.length; i++) assert.ok(Buffer.compare(sigs[i - 1].public_key, sigs[i].public_key) < 0);
  for (const s of sigs) {
    const kp = Keypair.fromPublicKey(StrKey.encodeEd25519PublicKey(s.public_key));
    assert.ok(kp.verify(Buffer.from(payload), s.signature));
  }
});
