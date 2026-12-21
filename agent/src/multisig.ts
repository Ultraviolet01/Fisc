// The owner as a Stellar multisig account: two of three keys must sign
// anything the owner does in the vault. This is Stellar's own account
// multisig, so the vault contract needs no change: its owner.require_auth()
// is checked against the account's signers and medium threshold.

import { authorizeEntry, Keypair, nativeToScVal, xdr } from "@stellar/stellar-sdk";

/** The signature value for several keys: sorted by public key, as the host requires. */
export function multiSignature(signers: Keypair[], payload: Uint8Array): xdr.ScVal {
  const sorted = [...signers].sort((a, b) => Buffer.compare(a.rawPublicKey(), b.rawPublicKey()));
  return xdr.ScVal.scvVec(
    sorted.map((kp) =>
      nativeToScVal(
        { public_key: kp.rawPublicKey(), signature: kp.sign(Buffer.from(payload)) },
        { type: { public_key: ["symbol", null], signature: ["symbol", null] } },
      ),
    ),
  );
}

/** An authorizeEntry for signAuthEntries that signs with every key given. */
export function multiAuthorizer(signers: Keypair[]) {
  return (entry: xdr.SorobanAuthorizationEntry, _signer: unknown, validUntil: number, passphrase: string, forAddress?: string) =>
    authorizeEntry(entry, async (_preimage, payload) => ({ signatureScVal: multiSignature(signers, payload) }) as never, validUntil, passphrase, forAddress);
}
