import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "sdlc-cc-"));
process.env.SDLC_DATA_DIR = dir;
const cfgPath = join(dir, "config.json");
process.env.SDLC_CONFIG = cfgPath;
writeFileSync(cfgPath, JSON.stringify({ default_platform: "claude", platforms: {} }));
const { updateSetting, describeConfig } = await import("../config/config-edit.js");
const { loadConfig } = await import("../config/config.js");
const raw = () => JSON.parse(readFileSync(cfgPath, "utf8"));

test("container settings and a platform's runtime are set, read back and unset", () => {
  updateSetting(undefined, "container.image", "my-worker-image");
  updateSetting(undefined, "container.env", "WORKER_API_KEY, OTHER_KEY");
  updateSetting(undefined, "container.memory_mb", 1024);
  updateSetting(undefined, "platforms.claude.runtime", "container");
  assert.deepEqual(raw().container, { image: "my-worker-image", env: ["WORKER_API_KEY", "OTHER_KEY"], memory_mb: 1024 });
  assert.equal(loadConfig().container?.image, "my-worker-image");
  assert.equal(loadConfig().platforms.claude.runtime, "container");
  assert.equal((describeConfig() as any).platforms.claude.runtime, "container");
  updateSetting(undefined, "platforms.claude.runtime", null);
  updateSetting(undefined, "container.env", null);
  assert.equal(raw().platforms.claude.runtime, undefined);
  assert.equal(raw().container.env, undefined);
});

test("bad container settings are refused", () => {
  assert.throws(() => updateSetting(undefined, "container.nope", "x"), /not a setting/);
  assert.throws(() => updateSetting(undefined, "container.env", "BAD NAME"), /variable names/);
  assert.throws(() => updateSetting(undefined, "platforms.claude.runtime", "vm"), /local or container/);
  assert.throws(() => updateSetting("/some/repo", "container.image", "x"), /global/);
  assert.throws(() => updateSetting(undefined, "container.memory_mb", "0"), />\s*0/);
});
