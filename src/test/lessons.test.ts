import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "sdlc-lessons-"));
process.env.SDLC_DATA_DIR = dir;
process.env.SDLC_CONFIG = join(dir, "config.json");
const fake = join(dir, "fake-ai.mjs");
writeFileSync(fake, `
import { readFileSync } from "node:fs";
const [,, promptFile, behaviour] = process.argv;
const prompt = readFileSync(promptFile, "utf8");
if (behaviour === "fail") { console.error("boom"); process.exit(1); }
const skill = /=== SKILL: ([a-z-]+) ===/.exec(prompt)?.[1];
const req = "# Requirement: import\\n\\n## Acceptance Criteria\\n1. an invalid order is rejected with an error\\n\\n## Open Questions\\nNone.\\n";
const check = "\\n## Decision Check\\n- **D1** — follows — AC1 keeps the validation\\n";
const docs = {
  "requirement-analysis": prompt.includes("=== REVISION ===") ? req + check : req,
  "lesson-mining": "# Lessons: import\\n\\n## Proposed Decisions\\n- **L1.** Write orders only through OrderService, never from an import\\n  - Why: the import skipped validation\\n  - Evidence: sent back from review\\n",
};
console.log("<<<ARTIFACT\\n" + docs[skill] + "\\nARTIFACT>>>");
`);
const configure = (behaviour: string) => writeFileSync(process.env.SDLC_CONFIG!, JSON.stringify({
  default_platform: "fake", require_model: false,
  platforms: { fake: { command: process.execPath, args: [fake, "{prompt_file}", behaviour], prompt_via: "file" } },
}));
configure("good");

const { Workflow } = await import("../plugins/sdlc/workflow/service.js");
(await import("./auto-assess.js")).autoAssessAll(Workflow);
const { updatePolicy } = await import("../plugins/sdlc/workflow/policy.js");
const { parseLessons } = await import("../plugins/sdlc/workflow/lessons.js");
const { createEngine } = await import("../plugins/sdlc/engine/wire.js");
const { getDispatch } = await import("../plugins/sdlc/dispatch/runner.js");
const { dispatchDir } = await import("../plugins/sdlc/stores/dispatch-store.js");

const wf = new Workflow();
const engine = createEngine(wf);
const light = { files_affected: 1, reversible: true, breaking: false, has_precedent: true, requirement_clarity: "high" as const };
let count = 0;
function newRepo(): string {
  const repo = join(dir, `repo${++count}`);
  mkdirSync(repo);
  execFileSync("git", ["init", "-q"], { cwd: repo });
  execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init"], { cwd: repo });
  return repo;
}
async function finish(id: string) {
  for (let i = 0; i < 150; i++) {
    if (getDispatch(id).status !== "in-flight") return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("dispatch never finished");
}
const isReady = async (id: string) => { const a = await engine.next(id); return a.kind === "needs_judgment" && a.code === "ready_for_review"; };

function atReview(repo = newRepo(), correction?: string) {
  const t = wf.createTask({ project_root: repo, title: "Import orders", source: "adhoc", flags: light });
  const toReview = () => { wf.transition(t.task_id, "test", "coded"); wf.transition(t.task_id, "review", "tests passed"); };
  toReview();
  if (correction) { wf.transition(t.task_id, "implementation", correction); toReview(); }
  return t;
}

test("a task that went straight through costs no lesson session", async () => {
  const t = atReview();
  assert.deepEqual(wf.lessons.signals(t.task_id), []);
  assert.ok(await isReady(t.task_id));
});

test("a corrected task gets one worker, its rule is parked, and once approved the next requirement must follow it", async () => {
  const repo = newRepo();
  const t = atReview(repo, "the import wrote to the table itself; use OrderService");
  const started = await engine.step(t.task_id);
  assert.equal(started.outcome, "dispatched", started.detail);
  await finish(started.dispatch_id!);
  const prompt = readFileSync(join(dispatchDir(started.dispatch_id!), "prompt.md"), "utf8");
  assert.match(prompt, /=== SKILL: lesson-mining ===[\s\S]*the import wrote to the table itself; use OrderService/);
  const settled = await engine.step(t.task_id);
  assert.equal(settled.outcome, "recorded", settled.detail);
  assert.match(settled.detail, /1 decision\(s\) proposed for the user to approve, none in force yet/);
  assert.ok(await isReady(t.task_id), "the same corrections are not mined twice");

  const pending = wf.candidates.list(repo).candidates;
  assert.equal(pending.length, 1);
  assert.deepEqual(wf.decisions.list(repo).in_force, []);
  wf.decisions.record({ project_root: repo, candidate_id: pending[0].id, decided_by: "me" });

  const next = wf.createTask({ project_root: repo, title: "Import refunds", source: "adhoc", flags: { ...light, requirement_clarity: "low" } });
  assert.equal(next.stage, "requirement");
  const first = await engine.step(next.task_id);
  await finish(first.dispatch_id!);
  assert.match(readFileSync(join(dispatchDir(first.dispatch_id!), "prompt.md"), "utf8"), /=== PROJECT DECISIONS[\s\S]*D1: Write orders only through OrderService/);
  const skipped = await engine.step(next.task_id);
  assert.equal(skipped.next?.kind, "dispatch", "a requirement that skips the decision is sent back by the server");
  const revision = await engine.step(next.task_id);
  await finish(revision.dispatch_id!);
  assert.match(readFileSync(join(dispatchDir(revision.dispatch_id!), "prompt.md"), "utf8"), /The server's check found:\n- D1 is not in "## Decision Check"/);
  const accepted = await engine.step(next.task_id);
  assert.deepEqual(accepted.next, { kind: "await_human_approval", stage: "requirement" });
});

test("a later correction makes one more session due", () => {
  const t = atReview(undefined, "wrong layer");
  wf.lessons.markRun(t.task_id, null);
  assert.equal(wf.lessons.due(t.task_id), false);
  const until = Date.now() + 5;
  while (Date.now() < until);
  wf.recordChange(t.task_id, "use the shared validator");
  assert.equal(wf.lessons.due(t.task_id), true);
});

test("one failed test run is routine, a second one is a signal; a bug always is", () => {
  const t = wf.createTask({ project_root: newRepo(), title: "x", source: "adhoc", flags: light });
  const fail = () => { wf.transition(t.task_id, "test", "coded"); wf.transition(t.task_id, "implementation", "tests failed"); };
  fail();
  assert.equal(wf.lessons.due(t.task_id), false);
  fail();
  assert.deepEqual(wf.lessons.signals(t.task_id).map((s) => s.kind), ["repeated_test_failure"]);
  const bug = wf.createTask({ project_root: newRepo(), title: "y", source: "adhoc", flags: light, kind: "bug" });
  assert.equal(wf.lessons.due(bug.task_id), true);
});

test("a failed lesson session does not hold up the task, and the policy turns mining off", async () => {
  configure("fail");
  const t = atReview(undefined, "wrong layer");
  const started = await engine.step(t.task_id);
  await finish(started.dispatch_id!);
  assert.equal((await engine.step(t.task_id)).outcome, "dispatch_failed");
  assert.ok(await isReady(t.task_id));
  configure("good");
  updatePolicy({ lesson_mining: false });
  try { assert.ok(await isReady(atReview(undefined, "wrong layer").task_id)); } finally { updatePolicy({ lesson_mining: true }); }
});

test("a task with lesson sessions can still be deleted", () => {
  const t = atReview(undefined, "wrong layer");
  wf.lessons.markRun(t.task_id, null);
  assert.deepEqual(wf.deleteTask(t.task_id).removed, [t.task_id]);
});

test("only the template's lines are read, at most three", () => {
  assert.deepEqual(parseLessons("# Lessons: x\n\n## Proposed Decisions\nNone.\n"), []);
  assert.deepEqual(parseLessons("## Not proposed\n- **L1.** a rule\n"), []);
  const many = `## Proposed Decisions\n${[1, 2, 3, 4].map((i) => `- **L${i}.** rule ${i}\n  - Why: w${i}`).join("\n")}\n`;
  assert.deepEqual(parseLessons(many).map((l) => l.evidence), ["Why: w1", "Why: w2", "Why: w3"]);
});
