// The live site's invoice reader (a Vercel function). Its only secret is ANTHROPIC_API_KEY,
// set in Vercel; no wallet, agent or guardian key belongs here.
import { answerInvoice, limiter, sameSite } from "../../agent/src/invoice-api.ts";

export const maxDuration = 60;

// Reading costs money and the site is public. This limit is per running copy of the function, so it
// slows abuse rather than capping it: the key's own spending limit is the hard stop.
// The dashboard reads up to ten invoices at once: two full batches and some retries fit.
const allow = limiter(30, 150, 10 * 60_000);
const json = (status: number, body: unknown) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

export async function POST(req: Request): Promise<Response> {
  if (!sameSite(req.headers.get("origin"), req.headers.get("host"))) return json(403, { error: "Only the Fisc dashboard may use this reader" });
  const who = req.headers.get("x-real-ip") ?? "unknown";
  if (!allow(who)) return json(429, { error: "That is a lot of invoices at once. Try again in ten minutes, or type the bill in" });
  const body = await req.json().catch(() => null);
  const { status, json: out } = await answerInvoice(body);
  return json(status, out);
}
