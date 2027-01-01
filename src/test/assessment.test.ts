import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

const dir = mkdtempSync(join(tmpdir(), "sdlc-assessment-"));
process.env.SDLC_DATA_DIR = dir;

const fake = join(dir, "fake-ai.mjs");
writeFileSync(fake, `
import { readFileSync } from "node:fs";
const [,, promptFile, behaviour] = process.argv;
const prompt = readFileSync(promptFile, "utf8");
const skill = /=== SKILL: ([a-z-]+) ===/.exec(prompt)?.[1];
const out = (doc) => console.log("<<<ARTIFACT\\n" + doc + "\\nARTIFACT>>>");
if (skill === "assessment-analysis") {
  if (behaviour === "assess-fail") { console.error("boom"); process.exit(1); }
  if (behaviour === "assess-garbage") out("this looks easy to me");
  else if (behaviour === "assess-secret") out('{"difficulty":"low","risk":"low","suggested_tier":"small"}\\nkey AKIAABCDEFGHIJKLMNOP');
  else out('{"difficulty":"low","risk":"medium","suggested_tier":"small"}');
  process.exit(0);
}
out("# Requirement: retry\\n\\n## Acceptance Criteria\\n1. a failing send is retried 3 times\\n2. a permanent failure returns false\\n\\n## Open Questions\\nNone.\\n");
`);
const cfgPath = join(dir, "config.json");
process.env.SDLC_CONFIG = cfgPath;
const writeCfg = (behaviour: string) => {
  writeFileSync(cfgPath, JSON.stringify({
    default_platform: "fake", require_model: false,
    platforms: { fake: { command: process.execPath, args: [fake, "{prompt_file}", behaviour], prompt_via: "file" } },
  }));
};
let repoCount = 0;
function newRepo(): string {
  const repo = join(dir, `repo${++repoCount}`);
  mkdirSync(repo);
  const g = (...a: string[]) => execFileSync("git", a, { cwd: repo, encoding: "utf8" });
  g("init", "-q"); g("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init");
  return repo;
}

const { Workflow } = await import("../plugins/sdlc/workflow/service.js");
const { createEngine } = await import("../plugins/sdlc/engine/wire.js");
const { getDispatch } = await import("../plugins/sdlc/dispatch/runner.js");
const { dispatchesSince } = await import("../plugins/sdlc/stores/dispatch-store.js");
const { parseAssessment } = await import("../shared/assessment.js");
const { assessmentRecords, assessmentReport, formatAssessmentReport } = await import("../plugins/sdlc/stores/assessment-store.js");

const wf = new Workflow();
const engine = createEngine(wf);
const risky = { files_affected: 6, reversible: true, breaking: true, has_precedent: false, requirement_clarity: "high" as const };
const heavyTask = (repo: string) => wf.createTask({ project_root: repo, title: "Retry webhooks", description: "Retry a failed send 3 times", source: "adhoc", flags: risky });

async function finish(id: string) {
  for (let i = 0; i < 150; i++) {
    const m = getDispatch(id);
    if (m.status !== "in-flight") return m;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("dispatch never finished");
}

async function firstTwoSteps(repo: string) {
  const t = heavyTask(repo);
  const first = await engine.step(t.task_id, { wait_seconds: 30 });
  assert.equal(first.outcome, "dispatched", first.detail);
  for (const m of dispatchesSince("", [t.task_id])) await finish(m.dispatch_id);
  const second = await engine.step(t.task_id);
  return { t, first, second };
}

test("parseAssessment accepts only the three fields with known values", () => {
  assert.deepEqual(parseAssessment('{"difficulty":"low","risk":"high","suggested_tier":"large"}'), { difficulty: "low", risk: "high", suggested_tier: "large" });
  assert.deepEqual(parseAssessment('```json\n{"difficulty":"medium","risk":"low","suggested_tier":"small"}\n```'), { difficulty: "medium", risk: "low", suggested_tier: "small" });
  assert.equal(parseAssessment("easy"), null);
  assert.equal(parseAssessment('{"difficulty":"low","risk":"low"}'), null);
  assert.equal(parseAssessment('{"difficulty":"trivial","risk":"low","suggested_tier":"small"}'), null);
  assert.equal(parseAssessment('{"difficulty":"low","risk":"low","suggested_tier":"small","extra":1}'), null);
  assert.equal(parseAssessment('{"difficulty":"low","risk":"low","suggested_tier":"small"} and more'), null);
  assert.equal(parseAssessment("[]"), null);
});

test("parseAssessment takes the measured size, both numbers or neither", () => {
  const rated = { difficulty: "low", risk: "low", suggested_tier: "small" };
  const sized = { ...rated, files_affected: 11, has_precedent: false };
  assert.deepEqual(parseAssessment(JSON.stringify(sized)), sized);
  for (const bad of [{ ...rated, files_affected: 3 }, { ...sized, files_affected: "3" }, { ...sized, files_affected: 1.5 }, { ...sized, has_precedent: "yes" }])
    assert.equal(parseAssessment(JSON.stringify(bad)), null);
});

test("every new task is assessed before its first session, and the route is the one triage chose", async () => {
  writeCfg("assess-good");
  const { t, first, second } = await firstTwoSteps(newRepo());
  assert.equal(first.action.kind, "dispatch");
  assert.equal(second.outcome, "recorded");
  assert.equal(wf.getTask(t.task_id).dispatch_id, first.dispatch_id);
  assert.equal(wf.getTask(t.task_id).flags.breaking, true);
  const all = dispatchesSince("", [t.task_id]);
  assert.equal(all.length, 2);
  const rec = assessmentRecords(t.task_id);
  const started = rec.find((r) => r.type === "started");
  assert.ok(started && started.type === "started");
  assert.notEqual(started.dispatch_id, first.dispatch_id);
  const result = rec.find((r) => r.type === "result");
  assert.ok(result && result.type === "result");
  assert.equal(result.status, "assessed");
  assert.match(result.assessment_id, /^asm_[0-9a-f]{8}$/);
  assert.equal(result.route, undefined);
  assert.deepEqual(result.assessment, { difficulty: "low", risk: "medium", suggested_tier: "small" });
  assert.equal(result.task_id, t.task_id);
  assert.equal(existsSync(join(dir, "triage-log.jsonl")), false);
});

test("an unparsed assessment is recorded, not dropped", async () => {
  writeCfg("assess-garbage");
  const { t } = await firstTwoSteps(newRepo());
  const result = assessmentRecords(t.task_id).find((r) => r.type === "result");
  assert.ok(result && result.type === "result");
  assert.equal(result.status, "unparsed");
  assert.equal(result.assessment, undefined);
  assert.match(result.raw ?? "", /looks easy/);
});

test("a failed assessment dispatch is recorded and does not block the task", async () => {
  writeCfg("assess-fail");
  const { t, second } = await firstTwoSteps(newRepo());
  const result = assessmentRecords(t.task_id).find((r) => r.type === "result");
  assert.ok(result && result.type === "result");
  assert.equal(result.status, "failed");
  assert.equal(second.outcome, "recorded");
});

test("assessment text is redacted before it is stored", async () => {
  writeCfg("assess-secret");
  const { t } = await firstTwoSteps(newRepo());
  const result = assessmentRecords(t.task_id).find((r) => r.type === "result");
  assert.ok(result && result.type === "result");
  assert.equal(result.status, "unparsed");
  assert.match(result.raw ?? "", /\[REDACTED:aws-access-key\]/);
  const file = readFileSync(join(dir, "assessment-log.jsonl"), "utf8");
  assert.equal(file.includes("AKIAABCDEFGHIJKLMNOP"), false);
});

test("the outcome is logged next to the assessment and the report joins them", async () => {
  writeCfg("assess-good");
  const { t } = await firstTwoSteps(newRepo());
  const outcome = assessmentRecords(t.task_id).filter((r) => r.type === "outcome").at(-1);
  assert.ok(outcome && outcome.type === "outcome");
  assert.equal(outcome.stage, wf.getTask(t.task_id).stage);
  assert.equal(outcome.retry_count, 0);
  assert.equal(outcome.test_failures, 0);
  assert.equal(outcome.files_changed, 0);
  const row = assessmentReport().find((r) => r.task_id === t.task_id);
  assert.ok(row);
  assert.equal(row.status, "assessed");
  assert.equal(row.assessment?.suggested_tier, "small");
  assert.equal(row.outcome?.stage, outcome.stage);
  assert.match(formatAssessmentReport([row]), new RegExp(t.task_id));
  assert.equal(existsSync(join(dir, "assessment-log.jsonl")), true);
});
