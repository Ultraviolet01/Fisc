// The owner as a Stellar multisig account: two of three keys must sign
// anything the owner does in the vault. This is Stellar's own account
// multisig, so the vault contract needs no change: its owner.require_auth()
// is checked against the account's signers and medium threshold.

import { Keypair, hash, nativeToScVal, xdr } from "@stellar/stellar-sdk";

/** Sign one Soroban authorization entry with several of the account's keys. */
export function multiAuthorizer(signers: Keypair[]) {
  return async (entry: xdr.SorobanAuthorizationEntry, _signer: unknown, validUntil: number, networkPassphrase: string) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const e: any = xdr.SorobanAuthorizationEntry.fromXDR(entry.toXDR());
    const creds = e.credentials().address();
    creds.signatureExpirationLedger(validUntil);
    const preimage = xdr.HashIdPreimage.envelopeTypeSorobanAuthorization(
      new xdr.HashIdPreimageSorobanAuthorization({
        networkId: hash(Buffer.from(networkPassphrase)),
        nonce: creds.nonce(),
        signatureExpirationLedger: validUntil,
        invocation: e.rootInvocation(),
      }),
    );
    const payload = hash(preimage.toXDR());
    // The host requires signatures sorted by public key, without duplicates.
    const sorted = [...signers].sort((a, b) => Buffer.compare(a.rawPublicKey(), b.rawPublicKey()));
    const sigs = sorted.map((kp) =>
      nativeToScVal({ public_key: kp.rawPublicKey(), signature: kp.sign(payload) }, { type: { public_key: ["symbol", null], signature: ["symbol", null] } }),
    );
    creds.signature(xdr.ScVal.scvVec(sigs));
    return e;
  };
}
