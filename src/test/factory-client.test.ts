import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import type { ExecutionEvent } from "../ai-factory-core/events/bus.js";
import type { ExecutionRequest } from "../ai-factory-core/client.js";

const dir = mkdtempSync(join(tmpdir(), "sdlc-fc-"));
process.env.SDLC_DATA_DIR = dir;
const fake = join(dir, "fake-ai.mjs");
writeFileSync(fake, `
const mode = process.env.FAKE_MODE || "";
if (mode === "slow") await new Promise((r) => setTimeout(r, 30000));
console.log("<<<ARTIFACT\\n# Requirement: x\\nARTIFACT>>>");
`);
const cfgPath = join(dir, "config.json");
writeFileSync(cfgPath, JSON.stringify({
  default_platform: "fake", require_model: false,
  platforms: { fake: { command: process.execPath, args: [fake], prompt_via: "stdin", model: "fake-model" } },
}));
process.env.SDLC_CONFIG = cfgPath;
const repo = join(dir, "repo");
mkdirSync(repo);
execFileSync("git", ["init", "-q"], { cwd: repo });
execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init"], { cwd: repo });
const { factoryClient } = await import("../plugins/sdlc/dispatch/factory-client.js");

const request = (key: string, extra: Partial<ExecutionRequest> = {}): ExecutionRequest => ({
  idempotencyKey: key, pluginId: "demo", prompt: "do the thing", workspace: { root: repo }, permission: "read-only", metadata: { label: "x" }, ...extra,
});

test("submit runs the worker and get returns a finished record with usage, worker and metadata", async () => {
  const seen: string[] = [];
  const off = factoryClient.subscribe((e: ExecutionEvent) => seen.push(e.name));
  const sub = await factoryClient.submit(request("k1"));
  const done = await factoryClient.get(sub.id, 20);
  off();
  assert.equal(done.status, "completed");
  assert.equal(done.worker.platform, "fake");
  assert.equal(done.usage?.source, "estimated");
  assert.equal(done.pluginId, "demo");
  assert.deepEqual(done.metadata.request_metadata, { label: "x" }, "the caller's metadata comes back as it was sent");
  assert.deepEqual(seen.slice(0, 3), ["execution.queued", "execution.started", "execution.completed"]);
});

test("submit with the same idempotency key returns the first record and starts nothing new", async () => {
  const a = await factoryClient.submit(request("k-same"));
  await factoryClient.get(a.id, 20);
  const b = await factoryClient.submit(request("k-same"));
  assert.equal(b.id, a.id);
  const all = await factoryClient.list();
  assert.equal(all.filter((r) => r.metadata.idempotency_key === "k-same").length, 1);
});

test("list filters by status, since and metadata, newest first; usage and workers answer from the same stores", async () => {
  const r = await factoryClient.submit(request("k-list", { metadata: { task_id: "T-list" } }));
  await factoryClient.get(r.id, 20);
  const mine = await factoryClient.list({ metadata: { task_id: "T-list" } });
  assert.deepEqual(mine.map((x) => x.id), [r.id]);
  assert.equal((await factoryClient.list({ status: "running" })).some((x) => x.id === r.id), false);
  assert.equal((await factoryClient.list({ since: "2999-01-01" })).length, 0);
  assert.equal((await factoryClient.list({ limit: 1 })).length, 1);
  const u = await factoryClient.usage({ match: { task_id: "T-list" } });
  assert.equal(u.total.dispatches, 1);
  const w = await factoryClient.workers();
  assert.ok(w.some((x) => x.id === "claude" && x.builtIn));
  assert.ok(w.some((x) => x.id === "fake" && !x.builtIn && x.model === "fake-model"));
});

test("cancel stops a running execution and returns its record; the request's time limit applies", async () => {
  process.env.FAKE_MODE = "slow";
  try {
    const slow = await factoryClient.submit(request("k-cancel"));
    assert.equal((await factoryClient.get(slow.id)).status, "running");
    await factoryClient.cancel(slow.id, "no longer needed");
    const done = await factoryClient.get(slow.id, 20);
    assert.equal(done.status, "failed");
    assert.equal(done.exit?.error, "no longer needed");
    const timed = await factoryClient.submit(request("k-limit", { limits: { timeoutMs: 600 } }));
    const t = await factoryClient.get(timed.id, 20);
    assert.equal(t.status, "failed");
    assert.match(t.exit?.error ?? "", /timed out after/);
  } finally { delete process.env.FAKE_MODE; }
});

test("a request over its cost limit is refused by submit", async () => {
  const { dispatchDir, metaFile } = await import("../plugins/sdlc/stores/dispatch-store.js");
  mkdirSync(dispatchDir("d_c0570002"), { recursive: true });
  writeFileSync(metaFile("d_c0570002"), JSON.stringify({
    dispatch_id: "d_c0570002", kind: "analysis", task_id: "T-cost", platform: "claude", project_root: repo, status: "completed",
    started_at: new Date().toISOString(), finished_at: new Date().toISOString(), usage: { source: "reported", input_tokens: 1, output_tokens: 1, cost_usd: 2 },
  }));
  await assert.rejects(factoryClient.submit(request("k-cost-2", { metadata: { task_id: "T-cost" }, limits: { maxCostUsd: 1 } })), /cost limit reached/);
  const ok = await factoryClient.submit(request("k-cost-3", { metadata: { task_id: "T-cost" }, limits: { maxCostUsd: 5 } }));
  assert.ok(ok.id);
});
