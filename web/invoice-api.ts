// The dashboard's invoice reader: POST /api/read-invoice on the local dev or
// preview server. It reuses the agent's reader (Claude Haiku 5.5) and its
// checks, so the Claude key stays on this machine and never reaches the page.
// Credentials: ANTHROPIC_API_KEY in the environment or agent/.env, or `ant auth login`.
import type { Plugin, ViteDevServer, PreviewServer } from "vite";
import type { IncomingMessage, ServerResponse } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const MAX = 6 * 1024 * 1024;
const agentDir = fileURLToPath(new URL("../agent/", import.meta.url));

function loadAgentEnv() {
  const file = agentDir + ".env";
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*(ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN)\s*=\s*(.+?)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}

const body = (req: IncomingMessage) =>
  new Promise<string>((ok, fail) => {
    let size = 0;
    const parts: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX * 1.4) { fail(new Error("the file is too large (6 MB at most)")); req.destroy(); return; }
      parts.push(c);
    });
    req.on("end", () => ok(Buffer.concat(parts).toString("utf8")));
    req.on("error", fail);
  });

function handler(load: (id: string) => Promise<Record<string, any>>) {
  return async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    if (req.url?.split("?")[0] !== "/api/read-invoice") return next();
    const send = (code: number, json: unknown) => { res.statusCode = code; res.setHeader("content-type", "application/json"); res.end(JSON.stringify(json)); };
    if (req.method !== "POST") return send(405, { error: "POST only" });
    // Same machine only: the page must come from this server.
    const origin = req.headers.origin;
    if (origin && new URL(origin).host !== req.headers.host) return send(403, { error: "other sites may not use this reader" });
    try {
      const { name, data, approved } = JSON.parse(await body(req)) as { name: string; data: string; approved?: string[] };
      const bytes = Buffer.from(String(data), "base64");
      if (!bytes.length || bytes.length > MAX) return send(400, { error: "send one invoice file, 6 MB at most" });
      loadAgentEnv();
      const inv = await load(agentDir + "src/invoice.ts");
      const cfg = await load(agentDir + "src/config.ts");
      const known = [...cfg.knownPayees()];
      for (const a of approved ?? []) if (typeof a === "string" && !known.some((k: { address: string }) => k.address === a)) known.push({ name: "an approved payee", address: a });
      const invoice = await inv.readInvoiceBlock(inv.blockFromBytes(String(name), bytes));
      send(200, inv.review(invoice, known));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      const auth = /api key|auth|credential|401/i.test(msg);
      send(auth ? 503 : 500, { error: auth ? "Claude is not set up on this machine: set ANTHROPIC_API_KEY (or run `ant auth login`) and restart the dashboard" : msg });
    }
  };
}

export function invoiceApi(): Plugin {
  let server: ViteDevServer | undefined;
  return {
    name: "fisc-invoice-api",
    configureServer(s) {
      server = s;
      s.middlewares.use(handler((id) => s.ssrLoadModule(id)));
    },
    configurePreviewServer(s: PreviewServer) {
      s.middlewares.use(handler(async (id) => {
        const { createServer } = await import("vite");
        server ??= await createServer({ configFile: false, server: { middlewareMode: true }, appType: "custom", logLevel: "silent" });
        return server.ssrLoadModule(id);
      }));
    },
  };
}
