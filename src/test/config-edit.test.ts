import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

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

test("agent roles: a model per role, repo over global, role over repo model, nothing set means the platform's own default", async () => {
  const { roleModel, modelFor, roleModels } = await import("../config/config.js");
  const root = "D:/work/RoleRepo";
  writeFileSync(cfgPath, JSON.stringify({ default_platform: "claude", platforms: {}, projects: { [root]: {} } }));
  assert.equal(modelFor(root, "coding"), undefined, "nothing set: the platform's default");
  assert.equal(roleModels(root).coding.from, "default");
  updateSetting(root, "model", "repo-model");
  assert.equal(modelFor(root, "coding"), "repo-model", "no role model: the repo's model, as before roles existed");
  updateSetting(undefined, "analysis_model", "global-strong");
  assert.equal(modelFor(root, "analysis"), "global-strong", "a global role model beats the repo model");
  assert.equal(modelFor(root, "coding"), "repo-model", "other roles are untouched");
  updateSetting(root, "analysis_model", "repo-strong");
  updateSetting(root, "coding_model", "cheap");
  assert.equal(roleModel(root, "analysis"), "repo-strong", "the repo's role model beats the global one");
  assert.equal(modelFor(root, "coding"), "cheap");
  assert.equal(modelFor(root, "coding", "one-off"), "one-off", "a model on the call beats everything");
  assert.equal(modelFor(root, "review"), "repo-model");
  assert.deepEqual(roleModels(root).coding, { model: "cheap", from: "role (repo)" });
  assert.equal(roleModels(root).triage.from, "repo model");
  updateSetting(root, "coding_model", null);
  assert.equal(modelFor(root, "coding"), "repo-model", "unset goes back to the fallback");
  assert.throws(() => updateSetting(root, "coder_model", "x"), /cannot be set per repo/);
});

test("retry_model: a coding session after failed tests uses it, other roles and first tries do not, and a model on the call still wins", async () => {
  const { modelFor } = await import("../config/config.js");
  const root = "D:/work/RetryRepo";
  writeFileSync(cfgPath, JSON.stringify({ default_platform: "claude", platforms: {}, projects: { [root]: {} } }));
  updateSetting(root, "coding_model", "cheap");
  assert.equal(modelFor(root, "coding", undefined, { retry: true }), "cheap", "no retry_model: nothing changes");
  updateSetting(undefined, "retry_model", "global-strong");
  assert.equal(modelFor(root, "coding", undefined, { retry: true }), "global-strong");
  assert.equal(modelFor(root, "coding"), "cheap", "a first try keeps the coding model");
  assert.equal(modelFor(root, "review", undefined, { retry: true }), undefined, "only coding sessions use it");
  updateSetting(root, "retry_model", "repo-strong");
  assert.equal(modelFor(root, "coding", undefined, { retry: true }), "repo-strong", "the repo's value beats the global one");
  assert.equal(modelFor(root, "coding", "one-off", { retry: true }), "one-off");
});

test("nested roles: analysis: { platform, model } routes and picks the model; nested beats flat, repo beats global, null means the default platform", async () => {
  const { rolePlatform, modelFor, roleModels } = await import("../config/config.js");
  const { pickPlatform } = await import("../plugins/sdlc/dispatch/context.js");
  const root = "D:/work/NestedRepo";
  writeFileSync(cfgPath, JSON.stringify({ default_platform: "cursor", platforms: { claude: {}, copilot: {}, cursor: {} }, projects: { [root]: {} } }));
  assert.equal(pickPlatform("analysis", root), "cursor", "nothing set: the default platform");
  assert.equal(pickPlatform("coding", root), "cursor");
  updateSetting(root, "analysis.platform", "claude");
  updateSetting(root, "analysis.model", "claude-sonnet-5-5");
  assert.deepEqual(saved().projects[root].analysis, { platform: "claude", model: "claude-sonnet-5-5" });
  assert.equal(pickPlatform("analysis", root), "claude");
  assert.equal(pickPlatform("coding", root), "cursor", "coding keeps the default platform");
  assert.equal(pickPlatform("analysis", root, undefined, "triage"), "cursor", "triage does not follow analysis: no setting of its own means the default platform");
  assert.equal(pickPlatform("coding", root, undefined, "test"), "cursor");
  assert.equal(pickPlatform("analysis", root, "copilot"), "copilot", "a platform on the call wins");
  assert.equal(modelFor(root, "analysis"), "claude-sonnet-5-5");
  assert.deepEqual(roleModels(root).analysis, { model: "claude-sonnet-5-5", from: "role (repo)" });

  updateSetting(root, "triage.platform", "copilot");
  assert.equal(pickPlatform("analysis", root, undefined, "triage"), "copilot");
  const withFlat = saved();
  withFlat.projects[root].analysis_platform = "cursor"; // as an older config file would have it
  writeFileSync(cfgPath, JSON.stringify(withFlat));
  assert.equal(pickPlatform("analysis", root), "claude", "nested analysis.platform beats flat analysis_platform");
  delete withFlat.projects[root].analysis_platform;
  writeFileSync(cfgPath, JSON.stringify(withFlat));

  updateSetting(undefined, "review.platform", "claude");
  updateSetting(undefined, "review.model", "claude-sonnet-5-5");
  assert.equal(rolePlatform(root, "review"), "claude", "inherits the global role");
  assert.equal(modelFor(root, "review"), "claude-sonnet-5-5");
  updateSetting(root, "review.platform", "default");
  assert.equal(saved().projects[root].review.platform, null);
  assert.equal(rolePlatform(root, "review"), "cursor", "null = the default platform, not the global role");
  updateSetting(root, "review.platform", null);
  assert.equal(rolePlatform(root, "review"), "claude", "unset goes back to the global role");
  assert.equal(rolePlatform(root, "coding"), undefined, "nothing configured: the caller uses default_platform");

  const other = "D:/work/FlatRepo";
  writeFileSync(cfgPath, JSON.stringify({ default_platform: "claude", platforms: { claude: {}, cursor: {}, copilot: {} }, review_platform: "copilot", projects: { [other]: { analysis_model: "m" } } }));
  assert.equal(pickPlatform("analysis", other), "claude", "a repo without a platform setting uses the default");
  assert.equal(pickPlatform("coding", other), "claude");
  assert.equal(rolePlatform(other, "review"), "copilot", "the global review platform sets the reviewer");
  assert.equal(modelFor(other, "analysis"), "m");

  writeFileSync(cfgPath, JSON.stringify({ default_platform: "claude", platforms: { claude: {}, cursor: {} }, projects: { [other]: { platform: "cursor" } } }));
  assert.equal(pickPlatform("analysis", other), "claude", "a platform left in an old config file on the repo is ignored");
});

test("nested roles: set and unset validate and clean up", () => {
  const root = "D:/work/NestedEdit";
  writeFileSync(cfgPath, JSON.stringify({ default_platform: "cursor", platforms: {}, projects: { [root]: {} } }));
  assert.throws(() => updateSetting(root, "analysis.platform", "nope"), /unknown platform/);
  assert.throws(() => updateSetting(root, "analysis.colour", "x"), /cannot be set per repo/);
  assert.throws(() => updateSetting("D:/work/Missing", "analysis.model", "x"), /not registered/);
  updateSetting(root, "coding.model", "composer-2.5");
  updateSetting(root, "coding.platform", "cursor");
  updateSetting(root, "coding.model", null);
  updateSetting(root, "coding.platform", null);
  assert.equal(saved().projects[root].coding, undefined, "an emptied role is removed");
  assert.ok("analysis.platform" in describeConfig(root).project_settings, "config show lists the nested keys");
});

test("writing a flat role key clears the nested field, so the newest write wins and is not silently overridden", () => {
  const root = "D:/work/FlatVsNested";
  writeFileSync(cfgPath, JSON.stringify({ default_platform: "cursor", platforms: { claude: {}, cursor: {} }, projects: { [root]: { analysis: { platform: "claude", model: "a" } } } }));
  updateSetting(root, "analysis_model", "b");
  assert.deepEqual(saved().projects[root].analysis, { platform: "claude" });
  assert.equal(saved().projects[root].analysis_model, "b");
  updateSetting(root, "analysis_platform", "cursor");
  assert.equal(saved().projects[root].analysis, undefined, "an emptied nested role is removed");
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
