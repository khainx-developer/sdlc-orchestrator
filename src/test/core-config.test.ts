import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "sdlc-cc-"));
process.env.SDLC_DATA_DIR = dir;
const cfgPath = join(dir, "config.json");
process.env.SDLC_CONFIG = cfgPath;
const { loadCoreConfig, normalizeGroup, DEFAULT_CORE_CONFIG } = await import("../ai-factory-core/config/core-config.js");
const { loadConfig, DEFAULT_CONFIG } = await import("../config/config.js");

const oldFile = {
  default_platform: "fake", dispatch_timeout_minutes: 12, require_model: false,
  platforms: { fake: { command: "node", model: "m" } },
  model_groups: { g: [{ platform: "fake", model: "a" }] },
  restrictions: { sandbox: true },
  branch_pattern: "wk/{key}", tests_first: true, projects: { "/r": { test_command: "npm t" } }, hooks: [], features: { ci_gate: true },
};

test("with no config file both loaders give the defaults, and the plugin defaults extend the core ones", () => {
  assert.deepEqual(loadCoreConfig(), DEFAULT_CORE_CONFIG);
  assert.deepEqual(loadConfig(), DEFAULT_CONFIG);
  assert.deepEqual({ ...DEFAULT_CONFIG, platforms: {} }, { ...DEFAULT_CONFIG, ...DEFAULT_CORE_CONFIG });
});

test("an old one-file config loads: core keeps its own keys only, the plugin loader still sees every key", () => {
  writeFileSync(cfgPath, JSON.stringify(oldFile));
  const core = loadCoreConfig();
  assert.deepEqual(Object.keys(core).sort(), ["default_platform", "dispatch_retention_days", "dispatch_timeout_minutes", "model_groups", "platforms", "require_model", "restrictions"]);
  assert.equal(core.dispatch_timeout_minutes, 12);
  assert.equal(core.dispatch_retention_days, 14, "a missing core key takes its default");
  const all = loadConfig();
  assert.equal(all.branch_pattern, "wk/{key}");
  assert.deepEqual(all.projects, oldFile.projects);
  assert.deepEqual(all.features, { ci_gate: true });
  for (const k of Object.keys(core) as (keyof typeof core)[]) assert.deepEqual(all[k], core[k]);
});

test("a config with only a platform name still loads", () => {
  writeFileSync(cfgPath, JSON.stringify({ default_platform: "cursor" }));
  assert.equal(loadCoreConfig().default_platform, "cursor");
  assert.deepEqual(loadCoreConfig().platforms, {});
  assert.equal(loadConfig().dispatch_timeout_minutes, 30);
});

test("model groups normalise the same from core: a list is a sequence, an object can rotate, an empty one is none", () => {
  assert.equal(normalizeGroup("g", [{ platform: "a" }])?.strategy, "sequence");
  assert.equal(normalizeGroup("g", { strategy: "rotate", members: [{ platform: "a" }] })?.strategy, "rotate");
  assert.equal(normalizeGroup("g", { members: [] }), undefined);
  assert.equal(normalizeGroup("g", undefined), undefined);
});
