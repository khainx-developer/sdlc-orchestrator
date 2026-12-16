import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const data = mkdtempSync(join(tmpdir(), "sdlc-cli-settings-"));
const repo = join(data, "my-api");
mkdirSync(repo);
const entry = resolve(dirname(fileURLToPath(import.meta.url)), "..", "cli", "index.js");

function cli(...args: string[]) {
  const r = spawnSync(process.execPath, [entry, ...args], { encoding: "utf8", env: { ...process.env, SDLC_DATA_DIR: data, SDLC_CONFIG: join(data, "config.json") } });
  return { code: r.status, out: r.stdout, err: r.stderr };
}
const config = () => JSON.parse(readFileSync(join(data, "config.json"), "utf8"));

test("repos add registers a folder, a second add says so, a missing folder is reported", () => {
  assert.match(cli("repos", "add", repo).out, /added /);
  assert.match(cli("repos", "add", repo).out, /already registered/);
  assert.match(cli("repos", "add", join(data, "missing")).err, /not found/);
  assert.equal(Object.keys(config().projects).length, 1);
});

test("repos remove reports a repo that was never registered", () => {
  assert.match(cli("repos", "remove", join(data, "other")).out, /was not registered/);
});

test("model set and reset go through the setting rules and need a registered repo", () => {
  assert.equal(cli("model", "set", "some-model", "--repo", repo).code, 0);
  assert.equal(Object.values<any>(config().projects)[0].model, "some-model");
  assert.equal(cli("model", "reset", "--repo", repo).code, 0);
  assert.equal("model" in Object.values<any>(config().projects)[0], false);
  const unregistered = cli("model", "set", "some-model", "--repo", join(data, "other"));
  assert.equal(unregistered.code, 1);
  assert.match(unregistered.err, /not registered/);
});

test("branch set refuses a pattern with no key placeholder and accepts a valid one", () => {
  const bad = cli("branch", "set", "feature/fixed");
  assert.equal(bad.code, 1);
  assert.equal(config().branch_pattern, undefined);
  assert.equal(cli("branch", "set", "feature/{key}").code, 0);
  assert.equal(config().branch_pattern, "feature/{key}");
  assert.equal(cli("branch", "set", "fix/{key}", "--repo", repo).code, 0);
  assert.equal(Object.values<any>(config().projects)[0].branch_pattern, "fix/{key}");
  assert.equal(cli("branch", "reset").code, 0);
  assert.equal(config().branch_pattern, undefined);
});
