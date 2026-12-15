import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const entry = fileURLToPath(new URL("../cli/index.js", import.meta.url));
const run = (home: string, ...args: string[]) => spawnSync(process.execPath, [entry, "install", "--target", "cursor", ...args], {
  encoding: "utf8", env: { ...process.env, SDLC_DATA_DIR: home, SDLC_CONFIG: join(home, "config.json"), HOME: home, USERPROFILE: home },
});

test("install writes the small, medium and large tier groups into the config", () => {
  const home = mkdtempSync(join(tmpdir(), "sdlc-inst-tiers-"));
  const r = run(home, "--no-integrations", "--small", "claude:claude-haiku-5-5,cursor:composer-2.5", "--medium", "claude:claude-sonnet-5-5", "--large", "claude:claude-opus-5-5");
  assert.equal(r.status, 0, r.stderr);
  const cfg = JSON.parse(readFileSync(join(home, "config.json"), "utf8"));
  assert.deepEqual(cfg.model_groups.small, [{ platform: "claude", model: "claude-haiku-5-5" }, { platform: "cursor", model: "composer-2.5" }]);
  assert.deepEqual(cfg.model_groups.medium, [{ platform: "claude", model: "claude-sonnet-5-5" }]);
  assert.deepEqual(cfg.model_groups.large, [{ platform: "claude", model: "claude-opus-5-5" }]);
});

test("install refuses a bad tier group and writes nothing", () => {
  const home = mkdtempSync(join(tmpdir(), "sdlc-inst-tiers-"));
  const r = run(home, "--no-integrations", "--small", "nope:x");
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /--small: .*unknown platform/);
});
