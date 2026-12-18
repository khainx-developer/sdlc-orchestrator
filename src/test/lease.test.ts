import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "sdlc-lease-"));
process.env.SDLC_DATA_DIR = dir;
const fake = join(dir, "fake-worker.mjs");
writeFileSync(fake, `
import { writeFileSync, existsSync } from "node:fs";
if (process.env.FAKE_MODE === "slow") await new Promise((r) => setTimeout(r, 30000));
writeFileSync("seen-by-worker.txt", "ready=" + existsSync("ready.flag") + " lease=" + process.env.LEASE_ID);
console.log("worker output");
`);
const cfgPath = join(dir, "config.json");
writeFileSync(cfgPath, JSON.stringify({
  default_platform: "fake", require_model: false,
  platforms: { fake: { command: process.execPath, args: [fake], prompt_via: "stdin", model: "fake-model" } },
}));
process.env.SDLC_CONFIG = cfgPath;
const folder = join(dir, "work");
mkdirSync(folder);

await import("../bootstrap.js");
const core = await import("../ai-factory-core/client.js");
const client = core.createFactoryClient();
if (!core.canLease(client)) throw new Error("the registered client cannot lease");

const base = (key: string) => ({ idempotencyKey: key, pluginId: "my-plugin", prompt: "", workspace: { root: folder }, permission: "read-only" as const, metadata: {} });
const until = async (cond: () => boolean) => { for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => setTimeout(r, 25)); };

test("a lease runs prepare before the worker starts, gives the worker the plugin's prompt and env, and calls onFinish with the result", async () => {
  const order: string[] = [];
  const rec = await client.lease(base("lease-1"), {
    prompt: (id) => { order.push("prompt"); return `lease ${id}`; },
    env: (id) => ({ LEASE_ID: id }),
    async prepare() { order.push("prepare"); writeFileSync(join(folder, "ready.flag"), "x"); },
    async onFinish(r) { order.push(`finish:${r.code}:${r.text.trim()}`); },
  });
  const done = await client.get(rec.id, 20);
  assert.equal(done.status, "completed");
  assert.deepEqual(order, ["prompt", "prepare", "finish:0:worker output"]);
  assert.match(readFileSync(join(folder, "seen-by-worker.txt"), "utf8"), /ready=true lease=\S+/);
});

test("an error returned by onFinish fails an execution the worker finished cleanly", async () => {
  const rec = await client.lease(base("lease-2"), { prompt: () => "p", async onFinish() { return { error: "the plugin rejected the result" }; } });
  const done = await client.get(rec.id, 20);
  assert.equal(done.status, "failed");
  assert.match(done.exit?.error ?? "", /the plugin rejected the result/);
});

test("a prepare that throws fails the lease and the worker never starts", async () => {
  const clean = join(dir, "clean");
  mkdirSync(clean);
  await assert.rejects(client.lease({ ...base("lease-3"), workspace: { root: clean } }, { prompt: () => "p", async prepare() { throw new Error("the app did not start"); } }), /the app did not start/);
  assert.equal(existsSync(join(clean, "seen-by-worker.txt")), false);
});

test("the plugin can end a running lease through the control handle it was given", async () => {
  process.env.FAKE_MODE = "slow";
  let kill: ((reason: string) => void) | undefined;
  const rec = await client.lease(base("lease-4"), { prompt: () => "p", async prepare(ctl) { kill = ctl.kill; } });
  await until(() => kill !== undefined);
  kill!("the plugin gave up");
  const done = await client.get(rec.id, 20);
  delete process.env.FAKE_MODE;
  assert.equal(done.status, "failed");
  assert.match(done.exit?.error ?? "", /the plugin gave up/);
});

test("a lease secret in the plugin's error text is redacted", async () => {
  const rec = await client.lease(base("lease-5"), { prompt: () => "p", async onFinish() { return { error: "token AKIAABCDEFGHIJKLMNOP leaked" }; } });
  const done = await client.get(rec.id, 20);
  assert.doesNotMatch(done.exit?.error ?? "", /AKIAABCDEFGHIJKLMNOP/);
});
