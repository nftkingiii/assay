/**
 * Live report server for `assay report --serve`. Binds to 127.0.0.1 only and
 * renders the same report HTML as the static file, freshly from the ledger on
 * each request, with a small live-reload script added only to the served page.
 */
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { statSync } from "node:fs";
import { basename, join } from "node:path";
import { readConfig } from "./config.js";
import { readRows } from "./ledger.js";
import { loadPrices } from "./prices.js";
import { buildReport } from "./report.js";

export const LIVE_HOST = "127.0.0.1";
export const DEFAULT_PORT = 4173;

export function liveReportHtml(root: string): string {
  const rows = readRows(join(root, ".assay", "ledger.jsonl"));
  const prices = loadPrices(root);
  const label = readConfig(root)?.label ?? null;
  return buildReport(rows, prices, new Date(), basename(root), label, true);
}

export function ledgerVersion(root: string): { size: number; mtimeMs: number } {
  const ledgerPath = join(root, ".assay", "ledger.jsonl");
  try {
    const stat = statSync(ledgerPath);
    return { size: stat.size, mtimeMs: stat.mtimeMs };
  } catch {
    return { size: 0, mtimeMs: 0 };
  }
}

function send(
  req: IncomingMessage,
  res: ServerResponse,
  status: number,
  type: string,
  body: string,
  extraHeaders: Record<string, string> = {},
): void {
  res.writeHead(status, {
    "Content-Type": type,
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  res.end(req.method === "HEAD" ? undefined : body);
}

export function createReportServer(root: string): Server {
  return createServer((req, res) => {
    if (req.method !== "GET" && req.method !== "HEAD") {
      send(req, res, 405, "text/plain; charset=utf-8", "Method not allowed", { Allow: "GET, HEAD" });
      return;
    }
    let pathname = "/";
    try {
      pathname = new URL(req.url ?? "/", `http://${LIVE_HOST}`).pathname;
    } catch {
      send(req, res, 400, "text/plain; charset=utf-8", "Bad request");
      return;
    }
    if (pathname === "/version") {
      send(req, res, 200, "application/json; charset=utf-8", JSON.stringify(ledgerVersion(root)));
      return;
    }
    if (pathname === "/" || pathname === "/index.html" || pathname === "/report.html") {
      try {
        send(req, res, 200, "text/html; charset=utf-8", liveReportHtml(root));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        send(req, res, 500, "text/plain; charset=utf-8", `Could not build report: ${message}`);
      }
      return;
    }
    send(req, res, 404, "text/plain; charset=utf-8", "Not found");
  });
}

export interface RunningServer {
  server: Server;
  host: string;
  port: number;
  url: string;
  close: () => Promise<void>;
}

export function startReportServer(root: string, port = DEFAULT_PORT): Promise<RunningServer> {
  return new Promise((resolve, reject) => {
    const server = createReportServer(root);
    server.once("error", reject);
    server.listen(port, LIVE_HOST, () => {
      const address = server.address();
      const actualPort = typeof address === "object" && address !== null ? address.port : port;
      resolve({
        server,
        host: LIVE_HOST,
        port: actualPort,
        url: `http://${LIVE_HOST}:${actualPort}`,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}
