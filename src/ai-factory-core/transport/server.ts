import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { FactoryClient } from "../client.js";
import type { ExecutionEvent } from "../events/bus.js";

export const CALLABLE = ["submit", "get", "cancel", "list", "workers", "usage"] as const;
export type CallableMethod = (typeof CALLABLE)[number];

export interface ServeOptions { port?: number; token?: string; maxBodyBytes?: number }
export interface ServedClient { host: string; port: number; token: string; close(): Promise<void> }

const HOST = "127.0.0.1";
const DEFAULT_MAX_BODY = 4 * 1024 * 1024;

const send = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

function authorised(req: IncomingMessage, token: string): boolean {
  const given = Buffer.from(String(req.headers.authorization ?? ""));
  const want = Buffer.from(`Bearer ${token}`);
  return given.length === want.length && timingSafeEqual(given, want);
}

function readBody(req: IncomingMessage, max: number): Promise<string> {
  return new Promise((ok, fail) => {
    let size = 0;
    const parts: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > max) { fail(Object.assign(new Error("body too large"), { status: 413 })); req.pause(); return; }
      parts.push(c);
    });
    req.on("end", () => ok(Buffer.concat(parts).toString("utf8")));
    req.on("error", fail);
  });
}

function stream(client: FactoryClient, res: ServerResponse) {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  res.write(": open\n\n");
  const off = client.subscribe((e: ExecutionEvent) => { res.write(`data: ${JSON.stringify(e)}\n\n`); });
  res.on("close", off);
}

async function call(client: FactoryClient, req: IncomingMessage, res: ServerResponse, max: number) {
  let parsed: { method?: unknown; args?: unknown };
  try { parsed = JSON.parse(await readBody(req, max)); } catch (e) {
    const status = (e as { status?: number }).status ?? 400;
    if (status === 413) { res.on("finish", () => req.destroy()); res.setHeader("connection", "close"); }
    return send(res, status, { ok: false, error: status === 413 ? "body too large" : "the body is not valid JSON" });
  }
  const method = parsed.method;
  if (typeof method !== "string" || !(CALLABLE as readonly string[]).includes(method)) return send(res, 404, { ok: false, error: `no such method '${String(method)}'` });
  const args = Array.isArray(parsed.args) ? parsed.args : [];
  try {
    const fn = client[method as CallableMethod] as (...a: unknown[]) => Promise<unknown>;
    send(res, 200, { ok: true, result: await fn.apply(client, args) });
  } catch (e) {
    send(res, 200, { ok: false, error: e instanceof Error ? e.message : String(e) });
  }
}

export async function serveFactoryClient(client: FactoryClient, opts: ServeOptions = {}): Promise<ServedClient> {
  const token = opts.token ?? randomBytes(24).toString("hex");
  const max = opts.maxBodyBytes ?? DEFAULT_MAX_BODY;
  const server = createServer((req, res) => {
    if (!authorised(req, token)) return send(res, 401, { ok: false, error: "not authorised" });
    if (req.method === "POST" && req.url === "/call") { void call(client, req, res, max); return; }
    if (req.method === "GET" && req.url === "/events") return stream(client, res);
    send(res, 404, { ok: false, error: "not found" });
  });
  await new Promise<void>((ok, fail) => { server.once("error", fail); server.listen(opts.port ?? 0, HOST, ok); });
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    host: HOST, port, token,
    close: () => new Promise<void>((ok) => { server.closeAllConnections(); server.close(() => ok()); }),
  };
}
