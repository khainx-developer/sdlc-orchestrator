import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "sdlc-group-req-"));
process.env.SDLC_DATA_DIR = dir;
const fake = join(dir, "fake-ai.mjs");
writeFileSync(fake, `
const [,, name, behaviour] = process.argv;
if (behaviour === "limit") { console.error("Error: usage limit reached for " + name); process.exit(1); }
console.log("ran on " + name);
`);
const platform = (name: string, behaviour: string) => ({ command: process.execPath, args: [fake, name, behaviour], prompt_via: "arg" });
const cfgPath = join(dir, "config.json");
writeFileSync(cfgPath, JSON.stringify({
  default_platform: "solo", require_model: false,
  platforms: {
    solo: platform("solo", "ok"), first: platform("first", "limit"), second: platform("second", "ok"), a: platform("a", "ok"), b: platform("b", "ok"),
    gone: { command: "definitely-not-a-real-command-xyz", args: [] },
  },
  model_groups: {
    duo: [{ platform: "first", model: "m-1" }, { platform: "second", model: "m-2" }],
    spin: { strategy: "rotate", members: [{ platform: "a" }, { platform: "b" }] },
  },
}));
process.env.SDLC_CONFIG = cfgPath;

const { createFactoryClient } = await import("../ai-factory-core/client.js");
await import("../bootstrap.js");
const { readDispatchRecord } = await import("../plugins/sdlc/stores/dispatch-store.js");
const client = createFactoryClient();

let n = 0;
const folder = () => { const p = join(dir, `ws-${++n}`); mkdirSync(p); return p; };
const submit = async (requirements: Record<string, string>) => {
  const rec = await client.submit({ idempotencyKey: `k-${++n}`, pluginId: "demo", prompt: "p", workspace: { root: folder() }, permission: "read-only", requirements });
  return { started: rec, final: await client.get(rec.id, 20) };
};

test("a request that names a group starts on its first member", async () => {
  const { started } = await submit({ group: "duo" });
  assert.equal(started.worker.platform, "first");
  assert.equal(started.worker.model, "m-1");
});

test("a member that hits a limit hands over to the next member of the group", async () => {
  const { started, final } = await submit({ group: "duo" });
  assert.equal(readDispatchRecord(started.id).rate_limited, true);
  assert.equal(final.worker.platform, "second");
  assert.equal(final.worker.model, "m-2");
  assert.equal(final.status, "completed");
});

test("a rotate group starts on a different member each time", async () => {
  const first = await submit({ group: "spin" });
  const second = await submit({ group: "spin" });
  assert.notEqual(first.started.worker.platform, second.started.worker.platform);
});

test("an unknown group is refused, and so is a group together with a platform or model", async () => {
  await assert.rejects(submit({ group: "nope" }), /unknown model group 'nope'/);
  await assert.rejects(submit({ group: "duo", platform: "solo" }), /group.*platform or model|platform or model.*group/);
  await assert.rejects(submit({ group: "duo", model: "x" }), /group.*platform or model|platform or model.*group/);
});

test("workers() reports whether each worker command can be found", async () => {
  const workers = await client.workers();
  const by = Object.fromEntries(workers.map((w) => [w.id, w]));
  assert.equal(by.solo.health.status, "ready");
  assert.equal(by.gone.health.status, "missing");
  assert.match(by.gone.health.detail, /definitely-not-a-real-command-xyz/);
  for (const w of workers) assert.ok(["ready", "missing"].includes(w.health.status), w.id);
});
