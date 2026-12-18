import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

const dir = mkdtempSync(join(tmpdir(), "sdlc-tier-"));
process.env.SDLC_DATA_DIR = dir;

const fake = join(dir, "fake-ai.mjs");
writeFileSync(fake, `
import { readFileSync } from "node:fs";
const [,, promptFile, assessment] = process.argv;
const prompt = readFileSync(promptFile, "utf8");
const skill = /=== SKILL: ([a-z-]+) ===/.exec(prompt)?.[1];
const out = (doc) => console.log("<<<ARTIFACT\\n" + doc + "\\nARTIFACT>>>");
if (skill === "assessment-analysis") { out(assessment); process.exit(0); }
out("# Requirement: retry\\n\\n## Acceptance Criteria\\n1. a failing send is retried 3 times\\n2. a permanent failure returns false\\n\\n## Open Questions\\nNone.\\n");
`);
const cfgPath = join(dir, "config.json");
process.env.SDLC_CONFIG = cfgPath;
const SMALL = '{"difficulty":"low","risk":"low","suggested_tier":"small"}';
const roots = new Set<string>();
const writeCfg = (assessment: string, extraProject: Record<string, unknown> = {}) => {
  writeFileSync(cfgPath, JSON.stringify({
    default_platform: "fake", require_model: false,
    model_groups: { small: [{ platform: "fake", model: "m-small" }], medium: [{ platform: "fake", model: "m-medium" }], large: [{ platform: "fake", model: "m-large" }] },
    projects: Object.fromEntries([...roots].map((r) => [r, extraProject])),
    platforms: { fake: { command: process.execPath, args: [fake, "{prompt_file}", assessment], prompt_via: "file" } },
  }));
};
let n = 0;
function newRepo(assessment: string, project?: Record<string, unknown>): string {
  const repo = join(dir, `repo${++n}`);
  mkdirSync(repo);
  const g = (...a: string[]) => execFileSync("git", a, { cwd: repo, encoding: "utf8" });
  g("init", "-q"); g("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init");
  roots.add(repo);
  writeCfg(assessment, project);
  return repo;
}

const { Workflow } = await import("../plugins/sdlc/workflow/service.js");
const { createEngine } = await import("../plugins/sdlc/engine/wire.js");
const { getDispatch } = await import("../plugins/sdlc/dispatch/runner.js");
const { dispatchesSince } = await import("../plugins/sdlc/stores/dispatch-store.js");
const { chooseTier, stageTier, skillTier } = await import("../shared/tier.js");
const { startAnalysisSession } = await import("../plugins/sdlc/dispatch/analysis-session.js");
const { sessionRole } = await import("../plugins/sdlc/engine/session-role.js");
const { assessmentRecords } = await import("../plugins/sdlc/stores/assessment-store.js");

const smallOk = { status: "assessed" as const, assessment: { difficulty: "low" as const, risk: "low" as const, suggested_tier: "small" as const } };
const calm = { breaking: false, reversible: true, retried_after_test_failure: false };

test("chooseTier gives small only for a clean small assessment", () => {
  assert.deepEqual(chooseTier({ ...calm, ...smallOk }), { tier: "small", reasons: ["assessed low difficulty and low risk, suggested small"] });
  const large = chooseTier({ ...calm, status: "assessed", assessment: { difficulty: "low", risk: "low", suggested_tier: "large" } });
  assert.equal(large.tier, "large");
  assert.equal(chooseTier({ ...calm, status: "assessed", assessment: { difficulty: "high", risk: "low", suggested_tier: "small" } }).tier, "large");
  assert.equal(chooseTier({ ...calm, status: "assessed", assessment: { difficulty: "low", risk: "high", suggested_tier: "small" } }).tier, "large");
});

test("chooseTier gives medium for a medium rating and raises a tier only", () => {
  const medium = chooseTier({ ...calm, status: "assessed", assessment: { difficulty: "medium", risk: "low", suggested_tier: "small" } });
  assert.equal(medium.tier, "medium");
  assert.equal(chooseTier({ ...calm, status: "assessed", assessment: { difficulty: "low", risk: "medium", suggested_tier: "small" } }).tier, "medium");
  assert.equal(chooseTier({ ...calm, status: "assessed", assessment: { difficulty: "low", risk: "low", suggested_tier: "medium" } }).tier, "medium");
  assert.equal(chooseTier({ ...calm, status: "assessed", assessment: { difficulty: "low", risk: "low", suggested_tier: "small" }, route_tier: "medium" }).tier, "medium");
  assert.equal(chooseTier({ ...calm, status: "assessed", assessment: { difficulty: "medium", risk: "low", suggested_tier: "small" }, route_tier: "small" }).tier, "medium");
});

test("every hard floor forces large even when the assessment says small", () => {
  const breaking = chooseTier({ ...calm, ...smallOk, breaking: true });
  assert.equal(breaking.tier, "large");
  assert.deepEqual(breaking.reasons, ["breaking"]);
  assert.deepEqual(chooseTier({ ...calm, ...smallOk, reversible: false }).reasons, ["not reversible"]);
  assert.deepEqual(chooseTier({ ...calm, ...smallOk, retried_after_test_failure: true }).reasons, ["a test failed on an earlier try"]);
  const reviewed = chooseTier({ ...calm, ...smallOk, review_changes_requested: true });
  assert.equal(reviewed.tier, "large");
  assert.deepEqual(reviewed.reasons, ["a review asked for changes on an earlier try"]);
  assert.deepEqual(chooseTier({ ...calm, ...smallOk, breaking: true, reversible: false }).reasons, ["breaking", "not reversible"]);
});

test("a missing, unparsed or failed assessment is never routed to small", () => {
  for (const status of ["none", "pending", "unparsed", "failed"] as const) {
    const r = chooseTier({ ...calm, status });
    assert.equal(r.tier, "large", status);
    assert.match(r.reasons[0], /assessment/);
  }
  assert.equal(chooseTier({ ...calm, status: "assessed" }).tier, "large");
});

const risky = { files_affected: 2, reversible: true, breaking: false, has_precedent: true, requirement_clarity: "low" as const };
async function firstStage(repo: string, flags = risky) {
  const wf = new Workflow();
  const engine = createEngine(wf);
  const t = wf.createTask({ project_root: repo, title: "Retry webhooks", description: "Retry a failed send 3 times", source: "adhoc", flags });
  const step = await engine.step(t.task_id, { wait_seconds: 30 });
  return { wf, t, step };
}

test("with tier routing on, a small assessment runs the stage on the small group and the choice is logged", async () => {
  const repo = newRepo(SMALL);
  const { t, step } = await firstStage(repo);
  assert.equal(step.outcome, "dispatched", step.detail);
  assert.equal(getDispatch(step.dispatch_id!).model, "m-small");
  assert.match(step.detail, /tier small/);
  const rec = assessmentRecords(t.task_id).find((r) => r.type === "tier");
  assert.ok(rec && rec.type === "tier");
  assert.equal(rec.tier, "small");
});

test("with tier routing on, a medium assessment runs the requirement stage one tier below, on the small group, and logs both tiers", async () => {
  const repo = newRepo('{"difficulty":"medium","risk":"low","suggested_tier":"small"}');
  const { t, step } = await firstStage(repo);
  assert.equal(step.outcome, "dispatched", step.detail);
  assert.equal(getDispatch(step.dispatch_id!).model, "m-small");
  assert.match(step.detail, /requirement stage runs one tier below the task tier medium/);
  const rec = assessmentRecords(t.task_id).filter((r) => r.type === "tier").at(-1);
  assert.ok(rec && rec.type === "tier");
  assert.equal(rec.tier, "medium");
  assert.equal(rec.stage, "requirement");
  assert.equal(rec.stage_tier, "small");
  const note = assessmentRecords(t.task_id).find((r) => r.type === "stage_session");
  assert.ok(note && note.type === "stage_session");
  assert.deepEqual([note.role, note.task_tier, note.stage_tier, note.dispatch_id], ["requirement", "medium", "small", step.dispatch_id]);
});

test("with tier routing on, a large assessment runs the requirement stage on the medium group", async () => {
  const repo = newRepo('{"difficulty":"high","risk":"low","suggested_tier":"large"}');
  const { step } = await firstStage(repo);
  assert.equal(step.outcome, "dispatched", step.detail);
  assert.equal(getDispatch(step.dispatch_id!).model, "m-medium");
});

test("stageTier moves a stage one tier from the task tier and clamps at both ends", () => {
  const task = (tier: "small" | "medium" | "large") => ({ tier, reasons: ["assessed"] });
  assert.equal(stageTier(task("small"), "requirement").tier, "small");
  assert.equal(stageTier(task("medium"), "requirement").tier, "small");
  assert.equal(stageTier(task("small"), "design").tier, "medium");
  assert.equal(stageTier(task("medium"), "plan").tier, "large");
  assert.equal(stageTier(task("large"), "design").tier, "large");
  assert.equal(stageTier(task("medium"), "bug-analysis").tier, "large");
  assert.equal(stageTier(task("small"), "review").tier, "medium");
  assert.equal(stageTier(task("medium"), "coding").tier, "medium");
  assert.equal(stageTier(task("medium"), "test-authoring").tier, "medium");
  assert.equal(stageTier(task("medium"), "unknown-stage").tier, "medium");
});

test("stageTier explains a move and leaves an unchanged choice as it was", () => {
  const moved = stageTier({ tier: "small", reasons: ["assessed"] }, "design");
  assert.deepEqual(moved.reasons, ["assessed", "the design stage runs one tier above the task tier small"]);
  const same = { tier: "medium" as const, reasons: ["assessed"] };
  assert.equal(stageTier(same, "coding"), same);
});

test("a floor keeps every stage on large, even the stage that normally runs below the task tier", () => {
  for (const role of ["requirement", "design", "plan", "bug-analysis", "test-authoring", "coding", "review"]) {
    const floored = stageTier(chooseTier({ ...calm, ...smallOk, breaking: true }), role);
    assert.equal(floored.tier, "large", role);
    assert.deepEqual(floored.reasons, ["breaking"], role);
  }
  assert.equal(stageTier(chooseTier({ ...calm, status: "failed" }), "requirement").tier, "large");
  assert.equal(stageTier(chooseTier({ ...calm, ...smallOk, review_changes_requested: true }), "requirement").tier, "large");
});

test("sessionRole names the stage of an analysis dispatch, and the kind of any other session", () => {
  const dispatch = (mode: "analysis" | "coding" | "authoring", stage: string) => ({ kind: "dispatch" as const, stage, mode, skill: null, inputs: [], feedback: [], why: "" });
  assert.equal(sessionRole(dispatch("analysis", "design")), "design");
  assert.equal(sessionRole(dispatch("analysis", "bug-analysis")), "bug-analysis");
  assert.equal(sessionRole(dispatch("coding", "implementation")), "coding");
  assert.equal(sessionRole(dispatch("authoring", "implementation")), "test-authoring");
  assert.equal(sessionRole({ kind: "start_review" }), "review");
});

test("a review started with a tier runs on that group, and one without falls back to the task's recorded tier", async () => {
  writeCfg(SMALL);
  const { reviewGroup } = await import("../plugins/sdlc/dispatch/review-session.js");
  assert.equal(reviewGroup("t-none", { tier: "medium" })?.name, "medium");
  assert.equal(reviewGroup("t-none", {})?.name, "large");
  assert.equal(reviewGroup("t-none", { tier: "small", model: "named" }), undefined);
});

test("with tier routing on, breaking flags use the large group although the assessment says small", async () => {
  const repo = newRepo(SMALL);
  const { step } = await firstStage(repo, { ...risky, breaking: true });
  assert.equal(step.outcome, "dispatched", step.detail);
  assert.equal(getDispatch(step.dispatch_id!).model, "m-large");
});

test("with tier routing on, an unparsed assessment uses the large group", async () => {
  const repo = newRepo("looks fine");
  const { step } = await firstStage(repo);
  assert.equal(step.outcome, "dispatched", step.detail);
  assert.equal(getDispatch(step.dispatch_id!).model, "m-large");
});

test("with no tier group at all the stage runs on the default platform and the repo model", async () => {
  const repo = newRepo(SMALL);
  writeFileSync(cfgPath, JSON.stringify({
    default_platform: "fake", require_model: false,
    projects: { [repo]: {} },
    platforms: { fake: { command: process.execPath, args: [fake, "{prompt_file}", SMALL], prompt_via: "file" } },
  }));
  const { step } = await firstStage(repo);
  assert.equal(step.outcome, "dispatched", step.detail);
  assert.equal(getDispatch(step.dispatch_id!).model ?? null, null);
});

test("skillTier follows the task tier and the stage offset, keeps a floored task on large, and gives a task-less skill a cheap default", () => {
  const medium = { tier: "medium" as const, reasons: ["assessed"] };
  assert.equal(skillTier("requirement-analysis", medium), "small");
  assert.equal(skillTier("design-analysis", medium), "large");
  assert.equal(skillTier("plan-creation", medium), "large");
  assert.equal(skillTier("task-breakdown", medium), "large");
  assert.equal(skillTier("bug-reproduction", medium), "large");
  assert.equal(skillTier("something-else", medium), "medium");
  assert.equal(skillTier("requirement-analysis", { tier: "large", reasons: ["breaking"], floored: true }), "large");
  assert.equal(skillTier("assessment-analysis", { tier: "large", reasons: ["breaking"], floored: true }), "small");
  assert.equal(skillTier("triage-analysis", null), "small");
  assert.equal(skillTier("module-analysis", null), "medium");
  assert.equal(skillTier("requirement-analysis", null), "large");
});

test("a stage session started by hand gets the same offset the engine applies, from the tier recorded for the task", async () => {
  const repo = newRepo('{"difficulty":"medium","risk":"low","suggested_tier":"small"}');
  const { t } = await firstStage(repo);
  const run = async (skill: string) => getDispatch((await startAnalysisSession({ task_id: t.task_id, project_root: repo, skill, instructions: "x" })).dispatch_id).model;
  assert.equal(await run("requirement-analysis"), "m-small");
  assert.equal(await run("design-analysis"), "m-large");
  assert.equal(await run("plan-creation"), "m-large");
});

test("a stage session started by hand for a floored task stays on large for every stage", async () => {
  const repo = newRepo(SMALL);
  const { t } = await firstStage(repo, { ...risky, breaking: true });
  const run = async (skill: string) => getDispatch((await startAnalysisSession({ task_id: t.task_id, project_root: repo, skill, instructions: "x" })).dispatch_id).model;
  assert.equal(await run("requirement-analysis"), "m-large");
  assert.equal(await run("design-analysis"), "m-large");
});

test("a read-only scan with no task tier runs on a cheap group instead of the large one", async () => {
  const repo = newRepo(SMALL);
  const run = async (skill: string) => getDispatch((await startAnalysisSession({ task_id: "knowledge-scan", project_root: repo, skill, instructions: "x" })).dispatch_id).model;
  assert.equal(await run("triage-analysis"), "m-small");
  assert.equal(await run("module-analysis"), "m-medium");
  assert.equal(await run("requirement-analysis"), "m-large");
});
