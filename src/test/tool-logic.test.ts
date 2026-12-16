import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.SDLC_DATA_DIR = mkdtempSync(join(tmpdir(), "sdlc-tool-logic-"));
const repo = mkdtempSync(join(tmpdir(), "sdlc-tool-repo-"));
const { Workflow } = await import("../plugins/sdlc/workflow/service.js");
const { applyPolicyPatch, policyView } = await import("../plugins/sdlc/workflow/policy.js");
const { autonomousRunStatus, resumeAutonomousRun } = await import("../plugins/sdlc/autopilot/run-control.js");
const { listPlatforms } = await import("../plugins/sdlc/dispatch/platform-list.js");
const { checkKnowledgeFreshness, removeKnowledgePage } = await import("../plugins/sdlc/knowledge/pages.js");

const { startE2eSession } = await import("../plugins/sdlc/dispatch/e2e-session.js");
const { startTestRun } = await import("../plugins/sdlc/dispatch/test-run.js");
const { dispatchResultView } = await import("../plugins/sdlc/dispatch/result-view.js");
const { repoSettingsView } = await import("../plugins/sdlc/dispatch/repo-settings-view.js");
const { usageReport } = await import("../plugins/sdlc/stores/usage-report.js");
const { dispatchCodingTask, assessTask } = await import("../plugins/sdlc/engine/wire.js");

const wf = new Workflow();
const task = () => wf.createTask({ project_root: repo, title: "t", source: "adhoc", flags: { files_affected: 1, reversible: true, breaking: false, has_precedent: true, requirement_clarity: "high" } });

test("recording a stage document takes exactly one of content or dispatch_id, and verification only from a dispatch", () => {
  const t = task();
  assert.throws(() => wf.recordStageArtifact(t.task_id, "requirement", { content: "x", dispatch_id: "d" }), /exactly one of content or dispatch_id/);
  assert.throws(() => wf.recordStageArtifact(t.task_id, "requirement", {}), /exactly one of content or dispatch_id/);
  assert.throws(() => wf.recordStageArtifact(t.task_id, "verification", { content: "x" }), /completed verify dispatch/);
  const r = wf.recordStageArtifact(t.task_id, "requirement", { content: "# Requirement\n" });
  assert.equal(r.version, 1);
});

test("the test levels report is refused while the option is off", () => {
  const t = task();
  assert.throws(() => wf.testLevelsReport(t.task_id), /test_levels/);
});

test("report_spec_wrong needs an issue text or a dispatch that reported one", () => {
  const t = task();
  assert.throws(() => wf.reportSpecWrongFrom(t.task_id, "plan", {}), /give dispatch_id of a spec_wrong dispatch, or issue text/);
});

test("a policy patch returns the new version and an invalid patch is refused", () => {
  const before = policyView();
  const r = applyPolicyPatch({});
  assert.equal(r.ok, true);
  assert.equal(r.version, before.version);
  assert.throws(() => applyPolicyPatch({ stages: "nope" }));
});

test("autonomous run status and resume refuse when there is no run", () => {
  assert.throws(() => autonomousRunStatus(wf, {}), /no runs yet/);
  assert.throws(() => resumeAutonomousRun(wf, "run_missing"));
});

test("the platform list names the built-in platforms and leaves out the generic one", () => {
  const l = listPlatforms();
  assert.ok(l.built_in.some((p) => p.id === "claude"));
  assert.equal(l.built_in.some((p) => p.id === "generic"), false);
});

test("deleting a knowledge page needs the user's approval, and freshness of an empty store is empty", () => {
  assert.throws(() => removeKnowledgePage(repo, "page.md", false), /needs the user's approval/);
  assert.deepEqual(checkKnowledgeFreshness(repo), []);
});

test("an e2e session is refused on main, and in a folder that is not a git repo", async () => {
  await assert.rejects(startE2eSession({ task_id: "t", project_root: repo, branch: "main", instructions: "x" }), /refusing to dispatch work onto main/);
  await assert.rejects(startE2eSession({ task_id: "t", project_root: repo, branch: "story/x", instructions: "x" }), /git/i);
});

test("a coding task is refused on main, and for a task that does not exist", async () => {
  await assert.rejects(dispatchCodingTask(wf, { task_id: "t", project_root: repo, branch: "master", instructions: "x" }), /refusing to dispatch coding work onto main/);
  await assert.rejects(dispatchCodingTask(null, { task_id: "t", project_root: repo, branch: "story/x", instructions: "x" }), /git|unknown task_id/i);
});

test("assessing a task that does not exist is refused", async () => {
  await assert.rejects(assessTask(null, "task_missing"), /unknown task 'task_missing'/);
  await assert.rejects(assessTask(wf, "task_missing"), /task_missing/);
});

test("a test run is refused in a folder that is not a git repo", () => {
  assert.throws(() => startTestRun("t", repo), /git/i);
});

test("a dispatch result for an unknown id is refused", async () => {
  await assert.rejects(dispatchResultView("dispatch_missing"));
});

test("the repo settings view carries the tiers, features, ticket source and e2e readiness", () => {
  const v = repoSettingsView(repo);
  for (const k of ["verify", "model_tiers", "tiers_without_model", "features", "ticket_source", "e2e_ready"]) assert.ok(k in v, k);
  assert.equal(v.e2e_ready, false);
});

test("the usage report adds a budget only when both a task and a repo are given", () => {
  assert.equal(usageReport({}).budget, undefined);
  assert.equal(usageReport({ task_id: "t" }).budget, undefined);
});
