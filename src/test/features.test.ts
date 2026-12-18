import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const W = process.platform === "win32" ? "D:/work" : "/work";

process.env.SDLC_DATA_DIR = mkdtempSync(join(tmpdir(), "sdlc-feat-"));
const { featureState, featureStates, repoSettings } = await import("../config/config.js");
const { setFeatures, setAtlassian, describeConfig, updateSetting } = await import("../config/config-edit.js");
const { requireFeature, FeatureOffError } = await import("../plugins/sdlc/workflow/features.js");

const A = `${W}/A`, B = `${W}/B`;
const cfgFile = join(process.env.SDLC_DATA_DIR!, "config.json");
const reset = (extra: object = {}) => writeFileSync(cfgFile, JSON.stringify({ default_platform: "claude", platforms: {}, projects: { [A]: {}, [B]: {} }, ...extra }));
const raw = () => JSON.parse(readFileSync(cfgFile, "utf8"));

test("every option is off by default, in a repo with no config and in one that has never heard of features", () => {
  reset();
  for (const s of Object.values(featureStates(A))) assert.deepEqual(s, { on: false, source: "default", missing: [] });
  assert.deepEqual(featureStates(`${W}/unregistered`).jira_write, { on: false, source: "default", missing: [] });
});

test("a repo's value beats the global one; 'default' removes the repo's value", () => {
  reset();
  setFeatures(undefined, { test_levels: true, ci_gate: true });
  assert.deepEqual(featureState(A, "test_levels"), { on: true, source: "global", missing: [] });
  setFeatures(A, { test_levels: false });
  assert.deepEqual(featureState(A, "test_levels"), { on: false, source: "repo", missing: [] });
  assert.equal(featureState(B, "test_levels").on, true);
  setFeatures(A, { test_levels: null });
  assert.equal(featureState(A, "test_levels").source, "global");
  assert.equal(raw().projects[A].features, undefined, "an empty features object is not left behind");
});

test("turning an option on needs its settings and the options it depends on, and nothing is written when refused", () => {
  reset();
  assert.throws(() => setFeatures(A, { jira_write: true }), /needs 'jira_project'/);
  assert.throws(() => setFeatures(A, { confluence_pull: true }), /needs 'confluence_space'/);
  assert.throws(() => setFeatures(A, { confluence_push: true }), /needs confluence_pull/);
  assert.throws(() => setFeatures(A, { nonsense: true }), /unknown option/);
  assert.throws(() => setFeatures(A, { release_notes: true }), /unknown option/);
  assert.equal(raw().projects[A].features, undefined);
  setAtlassian(A, { jira_project: "PM", confluence_space: "ENG", confluence_root_page: "12345" });
  setFeatures(A, { jira_write: true, confluence_pull: true });
  setFeatures(A, { confluence_push: true });
  assert.deepEqual(raw().projects[A].features, { jira_write: true, confluence_pull: true, confluence_push: true });
});

test("an option another one depends on cannot be turned off, and a needed setting cannot be cleared", () => {
  reset();
  setAtlassian(A, { confluence_space: "ENG", confluence_root_page: "9", jira_project: "PM" });
  setFeatures(A, { confluence_pull: true, confluence_push: true });
  assert.throws(() => setFeatures(A, { confluence_pull: false }), /cannot turn confluence_pull off while confluence_push is on/);
  assert.throws(() => setAtlassian(A, { confluence_space: null }), /cannot clear 'confluence_space'/);
  setFeatures(A, { confluence_pull: false, confluence_push: false });
  setAtlassian(A, { confluence_space: null });
  assert.equal(raw().projects[A].confluence_space, undefined);
});

test("a global default that a repo cannot satisfy shows as not ready there, and the server refuses its tool", () => {
  reset();
  setFeatures(undefined, { jira_write: true });
  assert.deepEqual(featureState(A, "jira_write"), { on: true, source: "global", missing: ["jira_project"] });
  assert.throws(() => requireFeature(A, "jira_write"), (e: any) => e instanceof FeatureOffError && /not ready: still needs jira_project/.test(e.message));
  setAtlassian(A, { jira_project: "PM" });
  assert.doesNotThrow(() => requireFeature(A, "jira_write"));
  assert.throws(() => requireFeature(B, "jira_write"), /not ready/);
});

test("requireFeature refuses an option that is off, with the command that turns it on, and a write option in an autonomous run", () => {
  reset();
  assert.throws(() => requireFeature(A, "ci_gate"), (e: any) => e instanceof FeatureOffError && /'ci_gate' is off for this repo/.test(e.message) && /features set ci_gate=on/.test(e.message));
  setFeatures(A, { ci_gate: true });
  assert.doesNotThrow(() => requireFeature(A, "ci_gate", { autonomous: true }), "a read option is fine in an autonomous run");
  setAtlassian(A, { jira_project: "PM" });
  setFeatures(A, { jira_write: true });
  assert.doesNotThrow(() => requireFeature(A, "jira_write"));
  assert.throws(() => requireFeature(A, "jira_write", { autonomous: true }), /never used in an autonomous run/);
});

test("settings are validated; the language is English only", () => {
  reset();
  assert.throws(() => setAtlassian(A, { jira_project: "pm" }), /Jira project key/);
  assert.throws(() => setAtlassian(A, { confluence_root_page: "https://x/y" }), /numeric id/);
  assert.throws(() => setAtlassian(A, { confluence_space: "a b" }), /space key/);
  assert.throws(() => setAtlassian(A, { docs_language: "vi" }), /English only/);
  assert.throws(() => setAtlassian(`${W}/none`, { jira_project: "PM" }), /not registered/);
  assert.throws(() => setFeatures(`${W}/none`, { ci_gate: true }), /not registered/);
  assert.deepEqual(setAtlassian(A, { jira_project: "PM", docs_language: "en" }).settings, { jira_project: "PM", docs_language: "en" });
});

test("the chat agent can read features but config set cannot change them; existing settings are untouched", () => {
  reset();
  setFeatures(undefined, { ci_gate: true });
  setFeatures(A, { test_levels: true });
  const d: any = describeConfig(A);
  assert.deepEqual(d.global.features, { ci_gate: true });
  assert.deepEqual(d.projects[A].features, { test_levels: true });
  assert.throws(() => updateSetting(A, "features", "on"), /cannot be set per repo/);
  assert.throws(() => updateSetting(undefined, "features", "on"), /cannot be set globally/);
  assert.deepEqual(Object.keys(repoSettings(A)).sort(), ["scope_allow", "scope_check", "shape_check", "test_command", "tests_first"]);
});

test("deploy needs ci_gate and a deploy_workflow before it can be turned on", () => {
  reset();
  assert.throws(() => setFeatures(A, { deploy: true }), /needs ci_gate/);
  setFeatures(A, { ci_gate: true });
  assert.throws(() => setFeatures(A, { deploy: true }), /needs 'deploy_workflow'.*config set deploy_workflow/);
});
