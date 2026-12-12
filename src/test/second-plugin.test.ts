import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExecutionEvent } from "../ai-factory-core/events/bus.js";

const dir = mkdtempSync(join(tmpdir(), "sdlc-second-"));
process.env.SDLC_DATA_DIR = dir;
const fake = join(dir, "fake-summariser.mjs");
writeFileSync(fake, `
import { readdirSync } from "node:fs";
if (process.env.FAKE_MODE === "slow") await new Promise((r) => setTimeout(r, 30000));
const names = readdirSync(process.cwd()).filter((n) => n !== ".git").sort();
console.log("The folder holds " + names.length + " entries: " + names.join(", "));
`);
const cfgPath = join(dir, "config.json");
writeFileSync(cfgPath, JSON.stringify({
  default_platform: "fake", require_model: false,
  platforms: { fake: { command: process.execPath, args: [fake], prompt_via: "stdin", model: "fake-model" } },
}));
process.env.SDLC_CONFIG = cfgPath;

const folder = join(dir, "notes");
mkdirSync(folder);
writeFileSync(join(folder, "a.txt"), "a");
writeFileSync(join(folder, "b.txt"), "b");

await import("../bootstrap.js");
const { createFactoryClient } = await import("../ai-factory-core/client.js");
const factoryClient = createFactoryClient();
const { FolderSummaryPlugin, PLUGIN_ID } = await import("./second-plugin/folder-summary.js");
const plugin = new FolderSummaryPlugin(factoryClient, "fake");

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN_SRC = resolve(HERE, "..", "..", "src", "test", "second-plugin");

test("the second plugin imports only the FactoryClient contract and types, nothing from plugins/sdlc", () => {
  const files = readdirSync(PLUGIN_SRC).filter((f) => f.endsWith(".ts"));
  assert.ok(files.length > 0);
  for (const f of files) {
    const text = readFileSync(join(PLUGIN_SRC, f), "utf8");
    const specs = [...text.matchAll(/(?:from\s+|import\(\s*)["']([^"']+)["']/g)].map((m) => m[1]);
    assert.ok(specs.length > 0);
    for (const s of specs) {
      assert.ok(!/plugins\/sdlc/.test(s), `${f} imports ${s}`);
      assert.ok(/ai-factory-core\/(client|events\/bus|execution\/record)\.js$/.test(s), `${f} imports ${s}`);
    }
    for (const m of text.matchAll(/^import\s+(?!type\b)[^;]*from\s+["'][^"']+["']/gm)) assert.fail(`${f} has a value import: ${m[0]}`);
  }
});

test("start, result and history run a read-only summary on the fake worker", async () => {
  const seen: string[] = [];
  const off = plugin.watch((e: ExecutionEvent) => seen.push(e.name));
  const id = await plugin.start(folder);
  const done = await plugin.result(id);
  off();
  assert.equal(done.status, "completed");
  assert.equal(done.text, "The folder holds 2 entries: a.txt, b.txt");
  assert.deepEqual(seen.slice(0, 3), ["execution.queued", "execution.started", "execution.completed"]);
  const again = await plugin.start(folder);
  assert.equal(again, id, "the same key returns the same execution");
  const history = await plugin.history();
  assert.deepEqual(history.map((h) => h.id), [id]);
});

test("usage is read per plugin and the worker list shows the fake worker", async () => {
  const u = await plugin.cost();
  assert.equal(u.total.dispatches, 1);
  assert.equal((await factoryClient.usage({ match: { plugin_id: "sdlc" } })).total.dispatches, 0);
  assert.ok((await plugin.workerIds()).includes("fake"));
});

test("stop cancels a running summary", async () => {
  process.env.FAKE_MODE = "slow";
  try {
    const id = await plugin.start(folder, "slow-one");
    await plugin.stop(id, "not needed");
    const done = await plugin.result(id);
    assert.equal(done.status, "failed");
    assert.equal(done.error, "not needed");
  } finally { delete process.env.FAKE_MODE; }
});
