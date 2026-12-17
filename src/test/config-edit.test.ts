import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const W = process.platform === "win32" ? "D:/work" : "/work";

const dir = mkdtempSync(join(tmpdir(), "sdlc-ce-"));
process.env.SDLC_DATA_DIR = join(dir, "data");
mkdirSync(process.env.SDLC_DATA_DIR);
const cfgPath = join(dir, "config.json");
process.env.SDLC_CONFIG = cfgPath;
const repo = join(dir, "app");
mkdirSync(repo);

const { addProject, removeProject, updateSetting, describeConfig } = await import("../config/config-edit.js");
const { worktreeSettings, ticketSource } = await import("../config/config.js");
const saved = () => JSON.parse(readFileSync(cfgPath, "utf8"));

test("add a project, turn worktree on and off, and loadConfig sees it at once", () => {
  assert.equal(addProject(repo).added, true);
  assert.equal(addProject(repo).added, false);
  assert.equal(worktreeSettings(repo).enabled, false, "off by default");
  updateSetting(repo, "worktree", "true");
  updateSetting(repo, "worktree_setup", "npm ci");
  assert.deepEqual(worktreeSettings(repo), { enabled: true, setup: "npm ci", sparse: false, sparse_paths: [] });
  updateSetting(repo, "worktree_sparse", "true");
  updateSetting(repo, "worktree_sparse_paths", "libs/shared, config");
  assert.deepEqual(worktreeSettings(repo), { enabled: true, setup: "npm ci", sparse: true, sparse_paths: ["libs/shared", "config"] });
  updateSetting(repo, "worktree", null);
  assert.equal(worktreeSettings(repo).enabled, false);
});

test("values are validated and typed", () => {
  updateSetting(repo, "scope_check", "fail");
  updateSetting(repo, "scope_allow", "package-lock.json, yarn.lock");
  updateSetting(repo, "tests_first", true);
  const p = Object.values<any>(saved().projects)[0];
  assert.deepEqual(p.scope_allow, ["package-lock.json", "yarn.lock"]);
  assert.equal(p.tests_first, true);
  assert.throws(() => updateSetting(repo, "platform", "copilot"), /cannot be set per repo/, "a repo has no platform of its own: set the role instead");
  assert.throws(() => updateSetting(repo, "scope_check", "maybe"), /off, warn or fail/);
  assert.throws(() => updateSetting(repo, "worktree", "perhaps"), /true or false/);
  assert.throws(() => updateSetting(repo, "branch_pattern", "feature/x"), /must contain/);
  assert.throws(() => updateSetting(repo, "branch_pattern", "f/{key}/{oops}"), /no other placeholder/);
  assert.throws(() => updateSetting(repo, "shared_dir", "/x"), /cannot be set per repo/);
  assert.throws(() => updateSetting(join(dir, "other"), "worktree", true), /not registered/);
});

test("global settings and platform models", () => {
  updateSetting(undefined, "default_platform", "claude");
  updateSetting(undefined, "branch_pattern", "feature/{key}");
  updateSetting(undefined, "platforms.copilot.model", "gpt-x");
  assert.equal(saved().platforms.copilot.model, "gpt-x");
  assert.throws(() => updateSetting(undefined, "worktree", true), /cannot be set globally/);
  assert.throws(() => updateSetting(undefined, "default_platform", null), /cannot be unset/);
  updateSetting(undefined, "platforms.copilot.model", null);
  assert.equal(saved().platforms.copilot.model, undefined);
  const d = describeConfig(repo);
  assert.equal(d.global.branch_pattern, "feature/{key}");
  assert.equal(Object.keys(d.projects).length, 1);
});

test("remove a project", () => {
  assert.equal(removeProject(repo).removed, true);
  assert.equal(removeProject(repo).removed, false);
  assert.throws(() => addProject(join(dir, "missing")), /not found/);
});

test("a session's model is the one on the call, then the repo's model, and the platform is the one on the call or the default", async () => {
  const { modelFor, tiersWithoutModel, tierGroup } = await import("../config/config.js");
  const { pickPlatform } = await import("../plugins/sdlc/dispatch/context.js");
  const root = `${W}/ModelRepo`;
  writeFileSync(cfgPath, JSON.stringify({ default_platform: "cursor", platforms: {}, projects: { [root]: {} } }));
  assert.equal(modelFor(root), undefined);
  assert.equal(pickPlatform(), "cursor");
  assert.equal(pickPlatform("claude"), "claude");
  updateSetting(root, "model", "repo-model");
  assert.equal(modelFor(root), "repo-model");
  assert.equal(modelFor(root, "one-off"), "one-off");
  assert.deepEqual(tiersWithoutModel(), ["small", "medium", "large"]);
  assert.equal(tierGroup("small"), undefined);
});

test("a tier without a group falls back to the nearest defined one, the stronger first", async () => {
  const { tierGroup, tiersWithoutModel } = await import("../config/config.js");
  writeFileSync(cfgPath, JSON.stringify({ default_platform: "claude", platforms: {}, model_groups: { small: [{ platform: "claude", model: "s" }], large: [{ platform: "claude", model: "l" }] } }));
  assert.equal(tierGroup("small")?.name, "small");
  assert.equal(tierGroup("medium")?.name, "large");
  assert.equal(tierGroup("large")?.name, "large");
  assert.deepEqual(tiersWithoutModel(), ["medium"]);
  writeFileSync(cfgPath, JSON.stringify({ default_platform: "claude", platforms: {}, model_groups: { small: [{ platform: "claude", model: "s" }] } }));
  assert.equal(tierGroup("large")?.name, "small");
});

test("per-role settings are gone: a role key or the old flat keys are refused", () => {
  const root = `${W}/GoneRepo`;
  writeFileSync(cfgPath, JSON.stringify({ default_platform: "cursor", platforms: {}, projects: { [root]: {} } }));
  for (const key of ["analysis.model", "coding.platform", "review.model_group", "coding_model", "retry_model", "review_platform", "tier_routing"]) {
    assert.throws(() => updateSetting(root, key, "x"), /cannot be set/, key);
    assert.throws(() => updateSetting(undefined, key, "x"), /cannot be set|unknown|Settable|Settings/, key);
  }
});

test("ticket_source defaults to jira, accepts github per repo, and rejects other values", () => {
  addProject(repo);
  assert.equal(ticketSource(repo), "jira");
  updateSetting(repo, "ticket_source", "github");
  assert.equal(ticketSource(repo), "github");
  assert.throws(() => updateSetting(repo, "ticket_source", "linear"), /jira or github/);
  updateSetting(repo, "ticket_source", null);
  assert.equal(ticketSource(repo), "jira");
  updateSetting(undefined, "ticket_source", "github");
  assert.equal(ticketSource(repo), "github");
  updateSetting(undefined, "ticket_source", null);
});
