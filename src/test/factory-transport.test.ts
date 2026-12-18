import { test } from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import type { ExecutionRecord } from "../ai-factory-core/execution/record.js";
import type { ExecutionEvent } from "../ai-factory-core/events/bus.js";
import type { FactoryClient, ExecutionRequest } from "../ai-factory-core/client.js";

const { serveFactoryClient } = await import("../ai-factory-core/transport/server.js");
const { RemoteFactoryClient } = await import("../ai-factory-core/transport/remote.js");

const rec = (id: string, extra: Partial<ExecutionRecord> = {}): ExecutionRecord => ({
  record_version: 1, id, pluginId: "my-plugin", status: "completed", workspace: { root: "repo A" },
  worker: { platform: "fake" }, timings: { started_at: "2026-01-01T00:00:00.000Z" }, metadata: {}, ...extra,
});

function fakeClient() {
  const seen: unknown[][] = [];
  const handlers = new Set<(e: ExecutionEvent) => void>();
  const client: FactoryClient = {
    async submit(r: ExecutionRequest) { seen.push(["submit", r]); if (r.prompt === "boom") throw new Error("the worker is missing"); return rec("e1", { output: r.prompt }); },
    async get(id, wait) { seen.push(["get", id, wait]); return rec(id); },
    async cancel(id, reason) { seen.push(["cancel", id, reason]); return rec(id, { status: "cancelled" }); },
    async list(f) { seen.push(["list", f]); return [rec("e1"), rec("e2")]; },
    async workers() { return [{ id: "fake", label: "fake", command: "node", builtIn: false, enforcesReadOnly: false, health: { status: "ready", detail: "found" } }]; },
    async usage() { return { total: { dispatches: 0, input_tokens: 0, output_tokens: 0, cost_usd: 0, reported: 0, duration_ms: 0 }, groups: {} }; },
    subscribe(h) { handlers.add(h); return () => { handlers.delete(h); }; },
  };
  return { client, seen, handlers };
}

const post = (port: number, path: string, headers: Record<string, string>, body: string) => new Promise<{ status: number; text: string }>((ok, fail) => {
  const req = request({ host: "127.0.0.1", port, path, method: "POST", headers }, (res) => {
    let text = ""; res.on("data", (c) => (text += c)); res.on("end", () => ok({ status: res.statusCode ?? 0, text }));
  });
  req.on("error", fail); req.end(body);
});

const until = async (cond: () => boolean) => { for (let i = 0; i < 100 && !cond(); i++) await new Promise((r) => setTimeout(r, 20)); };

test("a remote client calls every method of the served client and gets the same answers", async () => {
  const { client, seen } = fakeClient();
  const srv = await serveFactoryClient(client);
  try {
    const remote = new RemoteFactoryClient(`http://127.0.0.1:${srv.port}`, srv.token);
    const out = await remote.submit({ idempotencyKey: "k", pluginId: "my-plugin", prompt: "hello", workspace: { root: "repo A" }, permission: "read-only" });
    assert.equal(out.output, "hello");
    assert.equal((await remote.get("e9", 3)).id, "e9");
    assert.equal((await remote.cancel("e9", "no longer needed")).status, "cancelled");
    assert.equal((await remote.list({ pluginId: "my-plugin" })).length, 2);
    assert.equal((await remote.workers())[0].id, "fake");
    assert.equal((await remote.usage()).total.dispatches, 0);
    assert.deepEqual(seen.map((s) => s[0]), ["submit", "get", "cancel", "list"]);
    assert.deepEqual(seen[1], ["get", "e9", 3]);
  } finally { await srv.close(); }
});

test("an error from the served client reaches the remote caller with its message", async () => {
  const srv = await serveFactoryClient(fakeClient().client);
  try {
    const remote = new RemoteFactoryClient(`http://127.0.0.1:${srv.port}`, srv.token);
    await assert.rejects(remote.submit({ idempotencyKey: "k", pluginId: "p", prompt: "boom", workspace: { root: "r" }, permission: "read-only" }), /the worker is missing/);
  } finally { await srv.close(); }
});

test("a call without the token, with a wrong token, or for a method that is not offered is refused", async () => {
  const { client, seen } = fakeClient();
  const srv = await serveFactoryClient(client);
  try {
    const body = JSON.stringify({ method: "list", args: [] });
    assert.equal((await post(srv.port, "/call", { "content-type": "application/json" }, body)).status, 401);
    assert.equal((await post(srv.port, "/call", { authorization: "Bearer wrong", "content-type": "application/json" }, body)).status, 401);
    const auth = { authorization: `Bearer ${srv.token}`, "content-type": "application/json" };
    assert.equal((await post(srv.port, "/call", auth, JSON.stringify({ method: "constructor", args: [] }))).status, 404);
    assert.equal((await post(srv.port, "/call", auth, "not json")).status, 400);
    assert.equal((await post(srv.port, "/other", auth, body)).status, 404);
    assert.equal(seen.length, 0);
  } finally { await srv.close(); }
});

test("the server listens on the loopback address only and refuses a body that is too large", async () => {
  const srv = await serveFactoryClient(fakeClient().client, { maxBodyBytes: 100 });
  try {
    assert.equal(srv.host, "127.0.0.1");
    const auth = { authorization: `Bearer ${srv.token}`, "content-type": "application/json" };
    const big = await post(srv.port, "/call", auth, JSON.stringify({ method: "list", args: [{ pad: "x".repeat(500) }] }));
    assert.equal(big.status, 413);
  } finally { await srv.close(); }
});

test("a large answer with multi-byte text arrives intact", async () => {
  const text = "Xin chào thế giới 🙂 ".repeat(20000);
  const { client } = fakeClient();
  client.get = async (id) => rec(id, { output: text });
  const srv = await serveFactoryClient(client);
  try {
    const remote = new RemoteFactoryClient(`http://127.0.0.1:${srv.port}`, srv.token);
    assert.equal((await remote.get("e1")).output, text);
  } finally { await srv.close(); }
});

test("events of the served client reach a remote subscriber until it unsubscribes", async () => {
  const { client, handlers } = fakeClient();
  const srv = await serveFactoryClient(client);
  try {
    const remote = new RemoteFactoryClient(`http://127.0.0.1:${srv.port}`, srv.token);
    const got: ExecutionEvent[] = [];
    const off = remote.subscribe((e) => got.push(e));
    await until(() => handlers.size === 1);
    const ev: ExecutionEvent = { name: "execution.started", executionId: "e1", worker: { platform: "fake" }, metadata: { n: 1 } };
    for (const h of handlers) h(ev);
    await until(() => got.length === 1);
    assert.deepEqual(got[0], ev);
    off();
    await until(() => handlers.size === 0);
    assert.equal(handlers.size, 0);
  } finally { await srv.close(); }
});

test("a remote client with the wrong token gets a clear error", async () => {
  const srv = await serveFactoryClient(fakeClient().client);
  try {
    await assert.rejects(new RemoteFactoryClient(`http://127.0.0.1:${srv.port}`, "wrong").list(), /not authorised/);
  } finally { await srv.close(); }
});
