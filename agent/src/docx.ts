// The words in a Word file (.docx), for the invoice reader. A .docx is a zip of XML parts and
// comes from outside the company, so sizes are capped before anything is unpacked and the XML is
// scanned once, never handed to a parser that resolves entities or links.

import { inflateRawSync } from "node:zlib";

/** The file itself is the problem; the message is safe to show the person who chose it. */
export class BadFile extends Error {}

const MAX_PART = 5 * 1024 * 1024;
const MAX_ENTRIES = 2000;
const bad = () => new BadFile("That Word file could not be opened. Save it as a PDF and try again");

/** The parts that hold text, in reading order. */
const PARTS = [/^word\/header\d*\.xml$/, /^word\/document\d*\.xml$/, /^word\/footnotes\.xml$/, /^word\/endnotes\.xml$/, /^word\/footer\d*\.xml$/];

function parts(zip: Buffer): Map<string, string> {
  // The end record sits in the last 22 bytes, before a comment of at most 64 KB.
  const end = zip.lastIndexOf(Buffer.from("PK\x05\x06", "latin1"));
  if (end < 0 || end + 22 > zip.length) throw bad();
  const count = zip.readUInt16LE(end + 10);
  if (count > MAX_ENTRIES) throw bad();
  const out = new Map<string, string>();
  let budget = MAX_PART;
  for (let i = 0, at = zip.readUInt32LE(end + 16); i < count; i++) {
    if (zip.readUInt32LE(at) !== 0x02014b50) throw bad();
    const method = zip.readUInt16LE(at + 10), size = zip.readUInt32LE(at + 20), nameLen = zip.readUInt16LE(at + 28), local = zip.readUInt32LE(at + 42);
    const name = zip.toString("utf8", at + 46, at + 46 + nameLen);
    at += 46 + nameLen + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
    if (!PARTS.some((p) => p.test(name)) || out.has(name)) continue;
    const from = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const raw = zip.subarray(from, from + size);
    if (method !== 0 && method !== 8) throw bad(); // e.g. a password-protected file
    // The limit is on what comes out, whatever size the file claims.
    const xml = method === 8 ? inflateRawSync(raw, { maxOutputLength: Math.max(budget, 1) }) : raw;
    budget -= xml.length;
    if (budget < 0) throw bad();
    out.set(name, xml.toString("utf8"));
  }
  return out;
}

const ENTITY: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const decode = (s: string) =>
  s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|\w{2,4});/gi, (all, e: string) => {
    if (e[0] !== "#") return ENTITY[e] ?? all;
    const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1));
    return n <= 0x10ffff ? String.fromCodePoint(n) : "";
  });

/** Text runs only: deleted text and field codes are left out, table cells are split by tabs. */
function words(xml: string): string {
  let out = "", inText = false, fallback = 0;
  for (const [, tag, text] of xml.matchAll(/<([^<>]*)>|([^<]+)/g)) {
    if (text !== undefined) {
      if (inText && !fallback) out += decode(text);
      continue;
    }
    const name = tag!.split(/[\s/]/, 1)[0] || "/" + tag!.slice(1).trim();
    // Word stores a text box twice: once for new versions, once as a fallback.
    if (name === "mc:Fallback" && !tag!.endsWith("/")) fallback++;
    else if (name === "/mc:Fallback") fallback = Math.max(0, fallback - 1);
    else if (name === "w:t") inText = !tag!.endsWith("/");
    else if (name === "/w:t") inText = false;
    else if (fallback) continue;
    else if (name === "/w:tc" || tag === "w:tab/") out += "\t";
    else if (name === "/w:p" || name === "/w:tr" || name === "w:br" || name === "w:cr") out += "\n";
  }
  return out;
}

export function docxText(file: Buffer): string {
  let found: Map<string, string>;
  try {
    found = parts(file);
  } catch {
    throw bad(); // a truncated or crafted file, or one that unpacks past the limit
  }
  const text = PARTS.flatMap((p) => [...found].filter(([n]) => p.test(n)).map(([, xml]) => words(xml)))
    .join("\n")
    .replace(/\n\t/g, "\t")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (!text) throw new BadFile("That Word file has no text in it (perhaps only a picture). Save it as a PDF and try again");
  return text;
}
