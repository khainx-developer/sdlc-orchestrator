import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

const dir = mkdtempSync(join(tmpdir(), "sdlc-gate-"));
process.env.SDLC_DATA_DIR = dir;

const fake = join(dir, "fake-ai.mjs");
writeFileSync(fake, `
import { readFileSync } from "node:fs";
const [,, promptFile, assessment] = process.argv;
const prompt = readFileSync(promptFile, "utf8");
const skill = /=== SKILL: ([a-z-]+) ===/.exec(prompt)?.[1];
const out = (doc) => console.log("<<<ARTIFACT\\n" + doc + "\\nARTIFACT>>>");
if (skill === "assessment-analysis") { out(assessment); process.exit(0); }
if (!skill) { console.log("\`\`\`sdlc-result\\n" + JSON.stringify({ success: true, summary: "ok", needs_clarification: false, question: null, pr_number: null, spec_wrong: false, spec_issue: null }) + "\\n\`\`\`"); process.exit(0); }
out("# Requirement: retry\\n\\n## Acceptance Criteria\\n1. a failing send is retried 3 times\\n\\n## Open Questions\\nNone.\\n");
`);
const cfgPath = join(dir, "config.json");
process.env.SDLC_CONFIG = cfgPath;
const writeCfg = (assessment: string, requireModel = false) => writeFileSync(cfgPath, JSON.stringify({
  default_platform: "fake", require_model: requireModel,
  platforms: { fake: { command: process.execPath, args: [fake, "{prompt_file}", assessment], prompt_via: "file" } },
}));
const GOOD = '{"difficulty":"low","risk":"low","suggested_tier":"small"}';
let n = 0;
function newRepo(): string {
  const repo = join(dir, `repo${++n}`);
  mkdirSync(repo);
  const g = (...a: string[]) => execFileSync("git", a, { cwd: repo, encoding: "utf8" });
  g("init", "-q"); g("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init");
  return repo;
}

const { Workflow } = await import("../plugins/sdlc/workflow/service.js");
const { createEngine } = await import("../plugins/sdlc/engine/wire.js");
const { ensureAssessment } = await import("../plugins/sdlc/dispatch/assessment.js");
const { startAnalysisSession } = await import("../plugins/sdlc/dispatch/analysis-session.js");
const { startCodingSession } = await import("../plugins/sdlc/dispatch/coding-session.js");
const { getDispatch } = await import("../plugins/sdlc/dispatch/runner.js");
const { dispatchesSince } = await import("../plugins/sdlc/stores/dispatch-store.js");
const { taskAssessment, assessmentRecords } = await import("../plugins/sdlc/stores/assessment-store.js");

const wf = new Workflow();
const flags = { files_affected: 2, reversible: true, breaking: false, has_precedent: true, requirement_clarity: "low" as const };
const newTask = (repo: string) => wf.createTask({ project_root: repo, title: "Retry webhooks", description: "Retry a failed send 3 times", source: "adhoc", flags });
const target = (t: { task_id: string; project_root: string }) => ({ task_id: t.task_id, project_root: t.project_root, title: "Retry webhooks", description: "Retry a failed send 3 times" });

async function finish(id: string) {
  for (let i = 0; i < 150; i++) {
    const m = getDispatch(id);
    if (m.status !== "in-flight") return m;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("dispatch never finished");
}

async function assessed(t: { task_id: string; project_root: string }) {
  const started = await ensureAssessment(target(t));
  assert.equal(started.status, "pending");
  await finish(started.dispatch_id!);
  return ensureAssessment(target(t));
}

const analysis = (t: { task_id: string; project_root: string }) => startAnalysisSession({ task_id: t.task_id, project_root: t.project_root, skill: "requirement-analysis", instructions: "x" });
const coding = (t: { task_id: string; project_root: string }) => startCodingSession({ task_id: t.task_id, project_root: t.project_root, branch: "feature/x", instructions: "x" });

test("a session for a task with no recorded assessment is refused, then goes through once it is recorded", async () => {
  writeCfg(GOOD);
  const t = newTask(newRepo());
  await assert.rejects(analysis(t), /no recorded assessment/);
  await assert.rejects(coding(t), /no recorded assessment/);
  assert.equal(dispatchesSince("", [t.task_id]).length, 0);
  const done = await assessed(t);
  assert.equal(done.status, "assessed");
  assert.deepEqual(done.assessment, { difficulty: "low", risk: "low", suggested_tier: "small" });
  const ok = await analysis(t);
  assert.ok(ok.dispatch_id);
  await finish(ok.dispatch_id);
  const code = await coding(t);
  assert.ok(code.dispatch_id);
  await finish(code.dispatch_id);
});

test("assessing twice starts one session only", async () => {
  writeCfg(GOOD);
  const t = newTask(newRepo());
  await assessed(t);
  await ensureAssessment(target(t));
  assert.equal(dispatchesSince("", [t.task_id]).length, 1);
});

test("an unparsed assessment is stored, forces the full route and still unlocks the task", async () => {
  writeCfg("looks easy");
  const t = newTask(newRepo());
  const done = await assessed(t);
  assert.equal(done.status, "unparsed");
  const rec = assessmentRecords(t.task_id).find((r) => r.type === "result");
  assert.ok(rec && rec.type === "result");
  assert.equal(rec.route, "full");
  assert.match(rec.assessment_id, /^asm_/);
  const ok = await analysis(t);
  await finish(ok.dispatch_id);
});

test("a session that cannot start is recorded as failed, forces the full route and does not block the task", async () => {
  writeCfg(GOOD, true);
  const t = newTask(newRepo());
  const done = await ensureAssessment(target(t));
  assert.equal(done.status, "failed");
  const rec = assessmentRecords(t.task_id).find((r) => r.type === "result");
  assert.ok(rec && rec.type === "result");
  assert.equal(rec.route, "full");
  assert.match(rec.error ?? "", /no model is set/);
  writeCfg(GOOD, false);
  const ok = await analysis(t);
  await finish(ok.dispatch_id);
});

test("a task with no assessment marker (created before the gate) is not blocked", async () => {
  writeCfg(GOOD);
  const repo = newRepo();
  const ok = await startAnalysisSession({ task_id: "task_old00000", project_root: repo, skill: "requirement-analysis", instructions: "x" });
  await finish(ok.dispatch_id);
  assert.equal(taskAssessment("task_old00000").required, false);
  assert.equal((await ensureAssessment({ task_id: "task_old00000", project_root: repo, title: "t" })).status, "none");
});

test("advance waits for the assessment and starts no stage session before it is recorded", async () => {
  writeCfg(GOOD);
  const engine = createEngine(wf);
  const t = newTask(newRepo());
  const first = await engine.step(t.task_id);
  assert.equal(first.outcome, "waiting", first.detail);
  assert.match(first.detail, /assessment/);
  assert.equal(dispatchesSince("", [t.task_id]).length, 1);
  const second = await engine.step(t.task_id, { wait_seconds: 30 });
  assert.equal(second.outcome, "dispatched", second.detail);
  assert.equal(dispatchesSince("", [t.task_id]).length, 2);
});
