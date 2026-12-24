// Stellar addresses as people paste them: with spaces, line breaks, quotes or a full stop
// around them. Clean what cannot be part of an address, and say exactly what is wrong with the rest.

import { StrKey } from "@stellar/stellar-sdk";

const EDGE = /^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g;

/** The address without spaces, invisible characters and surrounding punctuation. */
export const cleanAddress = (raw: string) => raw.replace(/[\s\p{Cf}]+/gu, "").replace(EDGE, "").toUpperCase();

/** Why this cannot be paid, in words, or null for a valid Stellar account. */
export function accountProblem(raw: string): string | null {
  const a = cleanAddress(raw);
  if (!a) return "Paste the payee's Stellar account: it starts with G and has 56 characters.";
  if (a[0] === "C" && StrKey.isValidContract(a)) return "That is a contract or company vault (C…). A payee must be a Stellar account, which starts with G.";
  if (a[0] === "S" && StrKey.isValidEd25519SecretSeed(a)) return "That is a secret key! Never paste it anywhere. Use the account's public address, which starts with G.";
  if (a[0] !== "G") return "A Stellar account starts with G.";
  const bad = a.match(/[^A-Z2-7]/)?.[0];
  if (bad) return `A Stellar account never contains "${bad}". Copy it again instead of typing it.`;
  if (a.length < 56) return `This address is ${56 - a.length} character${a.length === 55 ? "" : "s"} short (${a.length} of 56). Copy the whole address again.`;
  if (a.length > 56) return `This address has ${a.length - 56} character${a.length === 57 ? "" : "s"} too many (${a.length}, not 56). Clear the box and paste it once.`;
  if (!StrKey.isValidEd25519PublicKey(a)) return "One of the characters is wrong: the address fails its own check. Copy it again.";
  return null;
}

/** In groups of four, to compare by eye. */
export const grouped = (a: string) => cleanAddress(a).match(/.{1,4}/g)?.join(" ") ?? "";
