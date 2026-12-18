import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "sdlc-tier-rv-"));
process.env.SDLC_DATA_DIR = dir;
const cfgPath = join(dir, "config.json");
process.env.SDLC_CONFIG = cfgPath;

const root = join(dir, "repo");
const writeCfg = (extra: Record<string, unknown>) => writeFileSync(cfgPath, JSON.stringify({
  default_platform: "fake", require_model: false, projects: { [root]: {} },
  model_groups: {
    small: [{ platform: "fake", model: "m-small" }],
    medium: [{ platform: "fake", model: "m-medium" }],
    large: [{ platform: "fake", model: "m-large" }],
  },
  ...extra,
}));

const { appendAssessmentRecord } = await import("../plugins/sdlc/stores/assessment-store.js");
const { reviewGroup } = await import("../plugins/sdlc/dispatch/review-session.js");
const { memberPlan, taskTier } = await import("../plugins/sdlc/dispatch/context.js");

const record = (task_id: string, tier: "small" | "medium" | "large") => appendAssessmentRecord({ type: "tier", at: new Date().toISOString(), task_id, tier, reasons: [] });
const verifyModel = (task_id: string) => memberPlan({ task_id }, () => ({ platform: "fake", model: "single" }))[0].model;

test("the review runs one tier above the task's last tier, and large stays large", () => {
  writeCfg({});
  record("t-review", "small");
  assert.equal(reviewGroup("t-review", {})?.name, "medium");
  record("t-review", "medium");
  assert.equal(reviewGroup("t-review", {})?.name, "large");
  record("t-review", "large");
  assert.equal(reviewGroup("t-review", {})?.name, "large");
});

test("a floored task reviews on large", () => {
  writeCfg({});
  appendAssessmentRecord({ type: "tier", at: new Date().toISOString(), task_id: "t-floor", tier: "large", reasons: ["breaking"], floored: true });
  assert.equal(reviewGroup("t-floor", {})?.name, "large");
});

test("verify runs on the group of the task's last tier", () => {
  writeCfg({});
  record("t-verify", "small");
  assert.equal(verifyModel("t-verify"), "m-small");
});

test("a task with no recorded tier is treated as large, the safe floor", () => {
  writeCfg({});
  assert.equal(taskTier("t-none"), "large");
  assert.equal(reviewGroup("t-none", {})?.name, "large");
  assert.equal(verifyModel("t-none"), "m-large");
});

test("with no tier groups at all the review and verify fall back to the default platform and the repo model", () => {
  writeCfg({ model_groups: {} });
  record("t-nogroup", "large");
  assert.equal(reviewGroup("t-nogroup", {}), undefined);
  assert.equal(verifyModel("t-nogroup"), "single");
});

test("a platform or model named on the call beats the tier", () => {
  writeCfg({});
  record("t-explicit", "large");
  assert.equal(reviewGroup("t-explicit", { model: "x" }), undefined);
});
