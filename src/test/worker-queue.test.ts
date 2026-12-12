import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { Scheduler } from "../ai-factory-core/execution/scheduler.js";
import type { ExecutionEvent } from "../ai-factory-core/events/bus.js";
import type { ExecutionRequest } from "../ai-factory-core/client.js";

const dir = mkdtempSync(join(tmpdir(), "sdlc-wq-"));
process.env.SDLC_DATA_DIR = dir;
const fake = join(dir, "fake-ai.mjs");
writeFileSync(fake, `
import { existsSync } from "node:fs";
let prompt = "";
for await (const c of process.stdin) prompt += c;
const gate = /gate:(\\S+)/.exec(prompt)?.[1];
while (gate && !existsSync(gate)) await new Promise((r) => setTimeout(r, 40));
console.log("done " + prompt.slice(0, 40));
`);
const cfgPath = join(dir, "config.json");
const writeCfg = (limit?: number, globalLimit?: number) => writeFileSync(cfgPath, JSON.stringify({
  default_platform: "fake", require_model: false, ...(globalLimit ? { max_concurrent: globalLimit } : {}),
  platforms: { fake: { command: process.execPath, args: [fake], prompt_via: "stdin", model: "fake-model", ...(limit ? { max_concurrent: limit } : {}) } },
}));
writeCfg(1);
process.env.SDLC_CONFIG = cfgPath;
const repo = join(dir, "repo");
mkdirSync(repo);
execFileSync("git", ["init", "-q"], { cwd: repo });
execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init"], { cwd: repo });
const { factoryClient } = await import("../plugins/sdlc/dispatch/factory-client.js");

const gateFile = (name: string) => join(dir, `gate-${name}`);
const open = (name: string) => writeFileSync(gateFile(name), "go");
const request = (key: string, gate: string, extra: Partial<ExecutionRequest> = {}): ExecutionRequest => ({
  idempotencyKey: key, pluginId: "demo", prompt: `gate:${gateFile(gate)}`, workspace: { root: repo }, permission: "read-only", ...extra,
});
const until = async (cond: () => boolean | Promise<boolean>, ms = 15000) => {
  const end = Date.now() + ms;
  while (!(await cond())) { if (Date.now() > end) throw new Error("timed out waiting"); await new Promise((r) => setTimeout(r, 40)); }
};
const statusOf = async (id: string) => (await factoryClient.get(id)).status;

test("the scheduler gives a slot at once under the limit and queues the rest in order", async () => {
  const s = new Scheduler();
  const a = s.request("w", 1);
  const b = s.request("w", 1);
  const c = s.request("w", 1);
  assert.ok(a.slot);
  assert.equal(b.slot, undefined);
  assert.equal(s.queued("w"), 2);
  const order: string[] = [];
  void b.ready.then(() => order.push("b"));
  void c.ready.then(() => order.push("c"));
  a.slot!.release();
  const slotB = await b.ready;
  assert.equal(s.queued("w"), 1);
  assert.deepEqual(order, ["b"]);
  slotB.release();
  (await c.ready).release();
  assert.deepEqual(order, ["b", "c"]);
  assert.equal(s.queued("w"), 0);
});

test("the scheduler does not limit a worker with no limit, and keeps workers apart", () => {
  const s = new Scheduler();
  for (let i = 0; i < 5; i++) assert.ok(s.request("free", undefined).slot);
  assert.ok(s.request("one", 1).slot);
  assert.ok(s.request("two", 1).slot);
  assert.equal(s.request("one", 1).slot, undefined);
});

test("releasing a slot twice frees only one place", async () => {
  const s = new Scheduler();
  const a = s.request("w", 1);
  const b = s.request("w", 1);
  const c = s.request("w", 1);
  a.slot!.release();
  a.slot!.release();
  await b.ready;
  assert.equal(c.slot, undefined);
  assert.equal(s.queued("w"), 1);
});

test("a cancelled waiter is refused and never takes a slot", async () => {
  const s = new Scheduler();
  const a = s.request("w", 1);
  const b = s.request("w", 1);
  const c = s.request("w", 1);
  b.cancel("not needed");
  await assert.rejects(b.ready, /not needed/);
  a.slot!.release();
  const slotC = await c.ready;
  assert.ok(slotC);
  assert.equal(s.queued("w"), 0);
});

test("a waiter that waits past its limit is refused with the wait in the message", async () => {
  const s = new Scheduler();
  s.request("w", 1);
  const b = s.request("w", 1, 60);
  await assert.rejects(b.ready, /waited 60 ms/);
  assert.equal(s.queued("w"), 0);
});

test("with a limit of one, a second submit is queued at once and starts when the first ends", async () => {
  writeCfg(1);
  const seen: string[] = [];
  const off = factoryClient.subscribe((e: ExecutionEvent) => seen.push(e.name));
  const a = await factoryClient.submit(request("q-a1", "a1"));
  const b = await factoryClient.submit(request("q-b1", "b1"));
  assert.equal(a.status, "running");
  assert.equal(b.status, "queued");
  assert.equal(b.process, undefined);
  assert.ok(b.timings.queued_at);
  assert.equal((await factoryClient.list({ status: "queued" })).some((r) => r.id === b.id), true);
  open("a1");
  await factoryClient.get(a.id, 20);
  await until(async () => (await statusOf(b.id)) === "running");
  assert.equal(seen.filter((n) => n === "execution.started").length >= 2, true);
  open("b1");
  const done = await factoryClient.get(b.id, 20);
  off();
  assert.equal(done.status, "completed");
  assert.ok(done.timings.queued_at);
  assert.ok((done.timings.queue_wait_ms ?? -1) >= 0);
});

test("a queued run that is cancelled never starts a process and the next one takes the place", async () => {
  writeCfg(1);
  const a = await factoryClient.submit(request("c-a", "ca"));
  const b = await factoryClient.submit(request("c-b", "cb"));
  const c = await factoryClient.submit(request("c-c", "cc"));
  assert.equal(b.status, "queued");
  assert.equal(c.status, "queued");
  const cancelled = await factoryClient.cancel(b.id, "no longer needed");
  assert.equal(cancelled.status, "failed");
  assert.match(cancelled.exit?.error ?? "", /no longer needed/);
  assert.equal(cancelled.process, undefined);
  open("ca");
  await until(async () => (await statusOf(c.id)) === "running");
  open("cc");
  assert.equal((await factoryClient.get(c.id, 20)).status, "completed");
  assert.equal((await factoryClient.get(a.id, 20)).status, "completed");
  const after = await factoryClient.get(b.id);
  assert.equal(after.status, "failed");
  assert.equal(after.process, undefined);
  assert.equal(existsSync(gateFile("cb")), false);
});

test("a request with a queue timeout is refused when no slot frees up in time", async () => {
  writeCfg(1);
  const a = await factoryClient.submit(request("t-a", "ta"));
  const b = await factoryClient.submit(request("t-b", "tb", { limits: { queueTimeoutMs: 150 } }));
  assert.equal(b.status, "queued");
  await until(async () => (await statusOf(b.id)) === "failed");
  const failed = await factoryClient.get(b.id);
  assert.match(failed.exit?.error ?? "", /waited 150 ms in the queue/);
  assert.equal(failed.process, undefined);
  open("ta");
  assert.equal((await factoryClient.get(a.id, 20)).status, "completed");
});

test("a platform with no limit runs every request at once", async () => {
  writeCfg(undefined);
  const a = await factoryClient.submit(request("n-a", "na"));
  const b = await factoryClient.submit(request("n-b", "nb"));
  assert.equal(a.status, "running");
  assert.equal(b.status, "running");
  open("na"); open("nb");
  await factoryClient.get(a.id, 20); await factoryClient.get(b.id, 20);
});

test("the global limit applies when the platform sets none, and the platform limit wins over it", async () => {
  writeCfg(undefined, 1);
  const a = await factoryClient.submit(request("g-a", "ga"));
  const b = await factoryClient.submit(request("g-b", "gb"));
  assert.equal(a.status, "running");
  assert.equal(b.status, "queued");
  open("ga"); open("gb");
  await factoryClient.get(a.id, 20); await factoryClient.get(b.id, 20);
  writeCfg(2, 1);
  const c = await factoryClient.submit(request("g-c", "gc"));
  const d = await factoryClient.submit(request("g-d", "gd"));
  assert.equal(c.status, "running");
  assert.equal(d.status, "running");
  open("gc"); open("gd");
  await factoryClient.get(c.id, 20); await factoryClient.get(d.id, 20);
});
