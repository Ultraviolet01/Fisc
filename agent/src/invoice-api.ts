// The invoice reader behind the dashboard's "Read an invoice": one uploaded file in,
// a checked draft (or a hold) out. Used by the local dashboard (web/invoice-api.ts) and
// by the live site's function (web/api/read-invoice.ts). It holds no wallet key and
// signs nothing: the owner checks every field and signs the bill in their own wallet.

import Anthropic from "@anthropic-ai/sdk";
import { MODEL } from "./model.ts";
import { BadFile } from "./docx.ts";
import { blockFromBytes, readInvoiceBlock, review } from "./invoice.ts";
import type { KnownPayee } from "./guard.ts";

/** Vercel takes 4.5 MB a request, and base64 adds a third. */
export const MAX_BYTES = 3 * 1024 * 1024;
/** What one invoice may cost to read: a long document is refused before Claude is asked to read it. */
export const MAX_TOKENS_IN = 30_000;

export type Answer = { status: number; json: unknown };
const no = (status: number, error: string): Answer => ({ status, json: { error } });

/** The page must come from the same site; a request with no Origin (not a browser) is refused too. */
export function sameSite(origin: string | null | undefined, host: string | null | undefined): boolean {
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

/** At most `each` calls per caller and `all` calls together in a window. Per running server. */
export function limiter(each: number, all: number, windowMs: number, now = Date.now) {
  let start = now(), total = 0;
  const by = new Map<string, number>();
  return (who: string): boolean => {
    if (now() - start >= windowMs) { start = now(); total = 0; by.clear(); }
    const n = by.get(who) ?? 0;
    if (n >= each || total >= all) return false;
    by.set(who, n + 1);
    total++;
    return true;
  };
}

export async function answerInvoice(body: unknown, known: KnownPayee[] = [], makeClient = () => new Anthropic({ timeout: 50_000, maxRetries: 1 })): Promise<Answer> {
  const { name, data, approved } = (body ?? {}) as { name?: unknown; data?: unknown; approved?: unknown };
  if (typeof name !== "string" || typeof data !== "string") return no(400, "Send one invoice file");
  const bytes = Buffer.from(data, "base64");
  if (!bytes.length) return no(400, "The file is empty");
  if (bytes.length > MAX_BYTES) return no(413, "The file is too large (3 MB at most)");
  const payees = [...known];
  for (const a of Array.isArray(approved) ? approved.slice(0, 200) : [])
    if (typeof a === "string" && /^G[A-Z2-7]{55}$/.test(a) && !payees.some((k) => k.address === a)) payees.push({ name: "an approved payee", address: a });
  try {
    const block = blockFromBytes(name, bytes);
    const client = makeClient();
    const { input_tokens } = await client.messages.countTokens({ model: MODEL, messages: [{ role: "user", content: [block] }] });
    if (input_tokens > MAX_TOKENS_IN) return no(413, "That document is too long to be one invoice. Send only the invoice's pages");
    return { status: 200, json: review(await readInvoiceBlock(block, client), payees) };
  } catch (e) {
    if (e instanceof BadFile) return no(422, e.message);
    const status = e instanceof Anthropic.APIError ? e.status : undefined;
    const why = e instanceof Error ? e.message : String(e);
    // Never the invoice, and never the provider's message, to the page.
    console.error("invoice reader:", status ?? "", e instanceof Error ? e.name : "error");
    if (status === 401 || status === 403 || /api ?key|auth(entication|Token)|credential/i.test(why)) return no(503, "The invoice reader is not set up here yet. Type the bill in instead");
    if (status === 429 || status === 529) return no(503, "The invoice reader is busy. Try again in a minute, or type the bill in");
    if (status === 400) return no(422, "Claude could not open that file. Try a PDF, Word (.docx), PNG, JPG, WebP or text invoice");
    return no(502, "The invoice could not be read. Try again, or type the bill in");
  }
}
