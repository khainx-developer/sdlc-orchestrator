import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const dir = mkdtempSync(join(tmpdir(), "sdlc-engine-"));
process.env.SDLC_DATA_DIR = dir;

const fake = join(dir, "fake-ai.mjs");
writeFileSync(fake, `
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
const [,, promptFile, behaviour] = process.argv;
const prompt = readFileSync(promptFile, "utf8");
const skill = /=== SKILL: ([a-z-]+) ===/.exec(prompt)?.[1];
if (behaviour === "hang") { console.log("working"); setInterval(() => {}, 1000); await new Promise(() => {}); }
if (behaviour === "fail") { console.error("boom"); process.exit(1); }
if (behaviour === "sneaky") writeFileSync("oops.txt", "x");
if (!skill && prompt.includes("test-writing step")) {
  if (behaviour !== "no-tests") { mkdirSync("tests", { recursive: true }); writeFileSync("tests/a.test.js", "// new test\\n"); }
  console.log("tests written");
  process.exit(0);
}
if (!skill) {
  const wrong = behaviour === "specwrong";
  if (!wrong) { mkdirSync("src", { recursive: true }); writeFileSync("src/feature.txt", prompt.includes("TEST FAILURE") ? "fixed" : "first"); }
  const result = { success: !wrong, summary: wrong ? "stopped" : "implemented", needs_clarification: false, question: null, pr_number: wrong ? null : 12, spec_wrong: wrong, spec_issue: wrong ? "step 2 contradicts step 4" : null };
  console.log("done\\n\`\`\`sdlc-result\\n" + JSON.stringify(result) + "\\n\`\`\`");
  process.exit(0);
}
const good = "# Requirement: retry\\n\\n## Acceptance Criteria\\n1. a failing send is retried 3 times\\n2. a permanent failure returns false\\n\\n## Open Questions\\nNone.\\n";
const weak = "# Requirement: retry\\n\\n## Acceptance Criteria\\n1. the page is fast\\n\\n## Open Questions\\nNone.\\n";
const asking = good.replace("None.", "- **Q1.** Which tenant?\\n  - Why it matters: scope\\n  - Suggested default: all tenants");
const review = behaviour === "changes" ? "## Verdict\\nchanges-requested\\n\\n## Findings\\n1. [major] src/send.ts: no retry\\n" : "## Verdict\\napprove\\n\\n## Findings\\nNone.\\n";
const docs = {
  "code-review": review,
  "requirement-analysis": behaviour === "weak-then-good" ? (prompt.includes("=== REVISION ===") ? good : weak) : behaviour === "questions" ? asking : good,
  "design-analysis": "# Design: retry\\n\\n## Chosen Approach\\nA queue.\\n",
  "bug-reproduction": behaviour === "no-scope" ? "# Bug Analysis: retry\\n\\n## Cause\\n- not found\\n" : "# Bug Analysis: retry\\n\\n## Cause\\n- \`src/send.ts:3\` — no retry (read)\\n\\n## Reproduction Test\\n- File: \`tests/a.test.js\`\\n- Test: retries\\n\\n## Fix Scope\\n- \`src/feature.txt\` — the fix\\n",
  "plan-creation": "# Plan: retry\\n\\n## Steps\\n1. src/send.ts\\n\\n## Files touched\\n- src/\\n\\n## Test Plan\\n- retries 3 times\\n",
};
console.log("<<<ARTIFACT\\n" + docs[skill] + "\\nARTIFACT>>>");
`);
const cfgPath = join(dir, "config.json");
const testCommands: Record<string, string> = {};
const testsFirstRepos = new Set<string>();
let current = "none";
const writeCfg = (behaviour: string) => {
  current = behaviour;
  writeFileSync(cfgPath, JSON.stringify({
    default_platform: "fake", require_model: false,
    projects: Object.fromEntries(Object.entries(testCommands).map(([root, test_command]) => [root, { test_command, ...(testsFirstRepos.has(root) ? { tests_first: true } : {}) }])),
    platforms: { fake: { command: process.execPath, args: [fake, "{prompt_file}", behaviour], prompt_via: "file" } },
  }));
};
const setTests = (repo: string, command: string) => { testCommands[repo] = command; writeCfg(current); };
const PASS = `${JSON.stringify(process.execPath)} -e "process.exit(0)"`;
const FAIL = `${JSON.stringify(process.execPath)} -e "console.log('AssertionError: expected 4, got 3'); process.exit(1)"`;
process.env.SDLC_CONFIG = cfgPath;

let repoCount = 0;
function newRepo(): string {
  const repo = join(dir, `repo${++repoCount}`);
  mkdirSync(repo);
  const g = (...a: string[]) => execFileSync("git", a, { cwd: repo, encoding: "utf8" });
  g("init", "-q"); g("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init");
  return repo;
}

const { Workflow } = await import("../plugins/sdlc/workflow/service.js");
const { updatePolicy } = await import("../plugins/sdlc/workflow/policy.js");
(await import("./auto-assess.js")).autoAssessAll(Workflow);
const { createEngine, createDriver } = await import("../plugins/sdlc/engine/wire.js");
const { autopilotLoop } = await import("../plugins/sdlc/autopilot/loop.js");
const { tickPrompt } = await import("../plugins/sdlc/autopilot/agent.js");
const { getDispatch, cancelDispatch } = await import("../plugins/sdlc/dispatch/runner.js");
const { dispatchesSince, dispatchDir } = await import("../plugins/sdlc/stores/dispatch-store.js");

const wf = new Workflow();
const engine = createEngine(wf);
const risky = { files_affected: 6, reversible: true, breaking: true, has_precedent: false, requirement_clarity: "high" as const };

function heavyTask(repo = newRepo(), flags = risky) {
  return wf.createTask({ project_root: repo, title: "Retry webhooks", description: "Retry a failed send 3 times", source: "adhoc", flags });
}
async function finish(id: string) {
  for (let i = 0; i < 150; i++) {
    const m = getDispatch(id);
    if (m.status !== "in-flight") return m;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("dispatch never finished");
}
const promptOf = (id: string) => readFileSync(join(dispatchDir(id), "prompt.md"), "utf8");
const dispatchCount = (task_id: string) => dispatchesSince("", [task_id]).length;

async function runStage(task_id: string) {
  const started = await engine.step(task_id);
  assert.equal(started.outcome, "dispatched", started.detail);
  await finish(started.dispatch_id!);
  const recorded = await engine.step(task_id);
  assert.equal(recorded.outcome, "recorded", recorded.detail);
  return { started, recorded };
}

test("advance walks a heavy task through requirement, design and plan and stops at the unapproved plan gate", async () => {
  writeCfg("none");
  const t = heavyTask();
  assert.equal(t.stage, "requirement");

  const req = await runStage(t.task_id);
  assert.equal(req.started.action.kind, "dispatch");
  assert.match(promptOf(req.started.dispatch_id!), /=== SKILL: requirement-analysis ===/);
  assert.match(promptOf(req.started.dispatch_id!), /Title: Retry webhooks/);
  const r1 = wf.getArtifact(t.task_id, "requirement");
  assert.match(r1.skill_version, /^requirement-analysis@[0-9a-f]{8}$/);
  assert.equal(r1.platform, "fake");
  assert.deepEqual(r1.input_refs, []);
  assert.equal(wf.getTask(t.task_id).dispatch_status, "completed");
  assert.deepEqual(req.recorded.next, { kind: "await_human_approval", stage: "requirement" });
  assert.equal((await engine.step(t.task_id)).outcome, "none");
  wf.approve(t.task_id, "requirement", "a human");
  assert.equal((await engine.next(t.task_id)).kind, "transition");

  const toDesign = await engine.step(t.task_id);
  assert.equal(toDesign.outcome, "transitioned");
  assert.equal(toDesign.stage_after, "design");

  const design = await runStage(t.task_id);
  assert.match(promptOf(design.started.dispatch_id!), /=== REQUIREMENT \(v1\) ===[\s\S]*a failing send is retried 3 times/);
  assert.deepEqual(wf.getArtifact(t.task_id, "design").input_refs, [{ stage: "requirement", version: 1 }]);
  assert.deepEqual(design.recorded.next, { kind: "await_human_approval", stage: "design" });
  assert.throws(() => wf.transition(t.task_id, "plan", "x"), /requires human approval/);
  wf.approve(t.task_id, "design", "a human");
  assert.equal((await engine.step(t.task_id)).stage_after, "plan");

  const plan = await runStage(t.task_id);
  assert.deepEqual(wf.getArtifact(t.task_id, "plan").input_refs, [{ stage: "requirement", version: 1 }, { stage: "design", version: 1 }]);
  assert.match(promptOf(plan.started.dispatch_id!), /=== DESIGN \(v1\) ===/);
  assert.deepEqual(plan.recorded.next, { kind: "await_human_approval", stage: "plan" });

  const before = dispatchCount(t.task_id);
  const gate = await engine.step(t.task_id);
  assert.equal(gate.outcome, "none");
  assert.equal(gate.action.kind, "await_human_approval");
  assert.equal(wf.getTask(t.task_id).stage, "plan");
  assert.equal(dispatchCount(t.task_id), before);
  assert.throws(() => wf.transition(t.task_id, "implementation", "x"), /requires human approval/);
  assert.equal(wf.getTask(t.task_id).history.some((h: any) => h.to_stage === "implementation"), false);

  wf.approve(t.task_id, "plan", "a human");
  const go = await engine.step(t.task_id);
  assert.equal(go.outcome, "transitioned");
  assert.equal(go.stage_after, "implementation");
  assert.equal(wf.getTask(t.task_id).stage, "implementation");
});

const heavyNotRisky = { ...risky, breaking: false, requirement_clarity: "low" } as unknown as typeof risky;

test("a task that is not risky still waits for the human at requirement and at design, but not at plan", async () => {
  writeCfg("none");
  const t = heavyTask(newRepo(), heavyNotRisky);
  const req = await runStage(t.task_id);
  assert.deepEqual(req.recorded.next, { kind: "await_human_approval", stage: "requirement" });
  assert.throws(() => wf.transition(t.task_id, "design", "x"), /requires human approval/);
  wf.approve(t.task_id, "requirement", "a human");
  assert.equal((await engine.step(t.task_id)).stage_after, "design");

  const design = await runStage(t.task_id);
  assert.deepEqual(design.recorded.next, { kind: "await_human_approval", stage: "design" });
  assert.equal((await engine.step(t.task_id)).outcome, "none");
  wf.approve(t.task_id, "design", "a human");
  assert.equal((await engine.step(t.task_id)).stage_after, "plan");

  const plan = await runStage(t.task_id);
  assert.equal(plan.recorded.next?.kind, "transition");
});

test("advance on a task with an in-flight dispatch waits and starts nothing", async () => {
  writeCfg("hang");
  const t = heavyTask(newRepo(), heavyNotRisky);
  const first = await engine.step(t.task_id);
  assert.equal(first.outcome, "dispatched");
  assert.equal(wf.getTask(t.task_id).dispatch_status, "in-flight");

  const again = await engine.step(t.task_id);
  assert.equal(again.action.kind, "wait_dispatch");
  assert.equal(again.outcome, "waiting");
  assert.equal(dispatchCount(t.task_id), 1);
  wf.approve(t.task_id, "requirement", "a human");
  assert.throws(() => wf.transition(t.task_id, "design", "x"), /still in-flight/);
  assert.equal(wf.getTask(t.task_id).stage, "requirement");

  cancelDispatch(first.dispatch_id!, "test over");
  await finish(first.dispatch_id!);
});

test("a dispatch the engine did not start for this stage is reported, not recorded", async () => {
  writeCfg("none");
  const t = heavyTask();
  const { startAnalysisSession } = await import("../plugins/sdlc/dispatch/analysis-session.js");
  const foreign = await startAnalysisSession({ task_id: t.task_id, project_root: t.project_root, skill: "requirement-analysis", instructions: "by hand" });
  wf.setDispatch(t.task_id, foreign.dispatch_id, "in-flight");
  await finish(foreign.dispatch_id);
  const r = await engine.step(t.task_id);
  assert.equal(r.outcome, "blocked");
  assert.match(r.detail, /not started by advance for stage 'requirement'/);
  assert.throws(() => wf.getArtifact(t.task_id, "requirement"), /no 'requirement' artifact/);
});

test("open questions stop the pipeline until they are answered", async () => {
  writeCfg("questions");
  const t = heavyTask();
  const { recorded } = await runStage(t.task_id);
  assert.equal(recorded.next?.kind, "await_human_answer");
  const before = dispatchCount(t.task_id);
  const wait = await engine.step(t.task_id);
  assert.equal(wait.outcome, "none");
  assert.deepEqual((wait.action as any).questions, [{ id: "Q1", question: "Which tenant?" }]);
  assert.equal(dispatchCount(t.task_id), before);
  assert.equal(wf.getTask(t.task_id).stage, "requirement");

  wf.answerQuestions(t.task_id, "requirement", [], ["Q1"]);
  wf.approve(t.task_id, "requirement", "a human");
  const moved = await engine.step(t.task_id);
  assert.equal(moved.outcome, "transitioned");
  assert.equal(moved.stage_after, "design");
});

test("a task that is not risky takes the suggested answers and goes on; a risky one asks", async () => {
  writeCfg("questions");
  const t = heavyTask(newRepo(), heavyNotRisky);
  await runStage(t.task_id);
  const before = dispatchCount(t.task_id);
  const taken = await engine.step(t.task_id);
  assert.equal(taken.outcome, "recorded");
  assert.match(taken.detail, /accepted the suggested answer for Q1/);
  assert.equal(wf.openQuestions(t.task_id, "requirement").questions.length, 0);
  assert.equal(taken.next?.kind, "await_human_approval");
  assert.equal(dispatchCount(t.task_id), before);
  wf.approve(t.task_id, "requirement", "a human");
  assert.equal((await engine.step(t.task_id)).outcome, "transitioned");

  const sensitive = wf.createTask({ project_root: newRepo(), title: "Rotate the payment keys", description: "Retry a failed send 3 times", source: "adhoc", flags: heavyNotRisky });
  await runStage(sensitive.task_id);
  const asked = await engine.step(sensitive.task_id);
  assert.equal(asked.outcome, "none");
  assert.equal(asked.next?.kind, "await_human_answer");
});

test("interactive_answers 'ask' keeps every open question for the human", async () => {
  writeCfg("questions");
  updatePolicy({ interactive_answers: "ask" });
  try {
    const t = heavyTask(newRepo(), heavyNotRisky);
    await runStage(t.task_id);
    const asked = await engine.step(t.task_id);
    assert.equal(asked.outcome, "none");
    assert.equal(wf.openQuestions(t.task_id, "requirement").questions.length, 1);
  } finally {
    updatePolicy({ interactive_answers: "accept_suggested" });
  }
});

test("a requirement that fails its gate is revised with the problems and the previous version", async () => {
  writeCfg("weak-then-good");
  const t = heavyTask(newRepo(), heavyNotRisky);
  const { recorded } = await runStage(t.task_id);
  assert.equal(recorded.next?.kind, "dispatch");
  assert.match(JSON.stringify(recorded.next), /cannot be tested as written/);
  wf.approve(t.task_id, "requirement", "a human");
  assert.throws(() => wf.transition(t.task_id, "design", "x"), /requirement quality gate/);

  const revise = await engine.step(t.task_id);
  assert.equal(revise.outcome, "dispatched");
  const prompt = promptOf(revise.dispatch_id!);
  assert.match(prompt, /PREVIOUS REQUIREMENT \(v1\)[\s\S]*the page is fast/);
  assert.match(prompt, /cannot be tested as written/);
  await finish(revise.dispatch_id!);
  const second = await engine.step(t.task_id);
  assert.equal(second.outcome, "recorded");
  assert.equal(second.artifact?.version, 2);
  assert.deepEqual(wf.getArtifact(t.task_id, "requirement", 2).input_refs, [{ stage: "requirement", version: 1 }]);
  wf.approve(t.task_id, "requirement", "a human");
  assert.equal((await engine.step(t.task_id)).outcome, "transitioned");
});

test("after the retry limit advance stops with needs_judgment and starts no more sessions", async () => {
  writeCfg("fail");
  const t = heavyTask();
  const limit = wf.policy().max_dispatch_retries + 1;
  for (let i = 0; i < limit; i++) {
    const s = await engine.step(t.task_id);
    assert.equal(s.outcome, "dispatched", `attempt ${i + 1}: ${s.detail}`);
    await finish(s.dispatch_id!);
    const f = await engine.step(t.task_id);
    assert.equal(f.outcome, "dispatch_failed");
    assert.equal(wf.getTask(t.task_id).dispatch_status, "failed");
  }
  assert.equal(dispatchCount(t.task_id), limit);
  const stop = await engine.step(t.task_id);
  assert.equal(stop.outcome, "none");
  assert.equal(stop.action.kind, "needs_judgment");
  assert.match(stop.detail, new RegExp(`${limit} dispatch attempt`));
  assert.equal(dispatchCount(t.task_id), limit);
  assert.equal(wf.getTask(t.task_id).stage, "requirement");
});

test("a read-only violation is untrusted: nothing is recorded and advance stops at needs_judgment", async () => {
  writeCfg("sneaky");
  const t = heavyTask();
  const s = await engine.step(t.task_id);
  assert.equal(s.outcome, "dispatched");
  const done = await finish(s.dispatch_id!);
  assert.deepEqual(done.read_only_violation, ["oops.txt"]);

  const f = await engine.step(t.task_id);
  assert.equal(f.outcome, "dispatch_failed");
  assert.match(f.detail, /read-only.*oops\.txt.*untrusted/);
  assert.equal(f.next?.kind, "needs_judgment");
  assert.throws(() => wf.getArtifact(t.task_id, "requirement"), /no 'requirement' artifact/);

  const again = await engine.step(t.task_id);
  assert.equal(again.action.kind, "needs_judgment");
  assert.equal(again.outcome, "none");
  assert.equal(dispatchCount(t.task_id), 1);
});

test("a parked task is left alone", async () => {
  writeCfg("none");
  const t = heavyTask();
  const run = wf.autonomy.startRun({ project_root: t.project_root, task_ids: [t.task_id] });
  wf.autonomy.park(t.task_id, "needs a human decision");
  const r = await engine.step(t.task_id);
  assert.equal(r.action.kind, "needs_judgment");
  assert.match(r.detail, /parked: needs a human decision/);
  assert.equal(dispatchCount(t.task_id), 0);
  wf.autonomy.stopRun(run.run.run_id);
});

test("an autonomous run may approve requirement and design for the human; the plan still waits and verification is never reached", async () => {
  writeCfg("none");
  const t = heavyTask();
  const calm = heavyTask(newRepo(), heavyNotRisky);
  const { run } = wf.autonomy.startRun({ project_root: calm.project_root, task_ids: [calm.task_id] });
  for (const stage of ["requirement", "design"]) {
    await runStage(calm.task_id);
    wf.approve(calm.task_id, stage, `autonomous:${run.run_id}`);
    assert.equal((await engine.step(calm.task_id)).outcome, "transitioned");
  }
  wf.autonomy.stopRun(run.run_id);

  wf.autonomy.startRun({ project_root: t.project_root, task_ids: [t.task_id] });
  for (const stage of ["requirement", "design", "plan"]) {
    await runStage(t.task_id);
    if (stage !== "plan") wf.approve(t.task_id, stage, "a human");
    if (stage !== "plan") assert.equal((await engine.step(t.task_id)).outcome, "transitioned");
  }
  const gate = await engine.step(t.task_id);
  assert.equal(gate.action.kind, "await_human_approval");
  assert.equal(wf.getTask(t.task_id).stage, "plan");
  assert.equal(wf.validTransitions(t.task_id).find((x) => x.stage === "verification"), undefined);
  assert.equal(wf.getTask(t.task_id).history.some((h: any) => h.to_stage === "verification"), false);
});

test("the active change log is part of the stage instructions", async () => {
  writeCfg("none");
  const t = heavyTask();
  wf.recordChange(t.task_id, "rename the queue to outbox", "src/send.ts");
  const s = await engine.step(t.task_id);
  assert.match(promptOf(s.dispatch_id!), /CHANGE LOG[\s\S]*1\. rename the queue to outbox \(affects: src\/send\.ts\)/);
  await finish(s.dispatch_id!);
});

test("a dry run reports the action and changes nothing", async () => {
  writeCfg("none");
  const t = heavyTask();
  const r = await engine.step(t.task_id, { dry_run: true });
  assert.equal(r.outcome, "planned");
  assert.equal(r.action.kind, "dispatch");
  assert.equal(dispatchCount(t.task_id), 0);
  assert.equal(wf.getTask(t.task_id).dispatch_status, null);
});

test("secret-looking text is redacted from what advance returns", async () => {
  writeCfg("none");
  const t = wf.createTask({ project_root: newRepo(), title: "x", source: "adhoc", flags: risky });
  wf.recordArtifact(t.task_id, "requirement", "# Requirement: x\n\n## Acceptance Criteria\n1. a failing send is retried 3 times\n\n## Open Questions\n- **Q1.** Use the key AKIAABCDEFGHIJKLMNOP for the sandbox?\n  - Why it matters: access\n  - Suggested default: none\n");
  const r = await engine.step(t.task_id);
  assert.equal(r.action.kind, "await_human_answer");
  assert.doesNotMatch(JSON.stringify(r), /AKIAABCDEFGHIJKLMNOP/);
});

test("the CLI command prints the action as JSON for a dry run", async () => {
  writeCfg("none");
  const t = heavyTask();
  const cli = join(dirname(fileURLToPath(import.meta.url)), "..", "cli", "index.js");
  const out = execFileSync(process.execPath, [cli, "advance", t.task_id, "--dry-run", "--json"], { encoding: "utf8", env: { ...process.env } });
  const j = JSON.parse(out);
  assert.equal(j.outcome, "planned");
  assert.equal(j.action.kind, "dispatch");
  assert.equal(j.action.skill, "requirement-analysis");
  assert.equal(dispatchCount(t.task_id), 0);
});

const REQ = "# Requirement: retry\n\n## Acceptance Criteria\n1. a failing send is retried 3 times\n2. a permanent failure returns false\n\n## Open Questions\nNone.\n";
const PLAN = "# Plan: retry\n\n## Steps\n1. `src/send.ts` - retry\n\n## Files touched\n- `src/send.ts`   (the change)\n- src/\n\n## Test Plan\n- retries 3 times\n";

function atImplementation(command = PASS, options: { testsFirst?: boolean; description?: string; kind?: "bug" } = {}) {
  const repo = newRepo();
  if (options.testsFirst) testsFirstRepos.add(repo);
  setTests(repo, command);
  const t = options.kind ? wf.createTask({ project_root: repo, title: "Retry loses a send", description: "A failed send is dropped", source: "adhoc", flags: risky, kind: options.kind }) : options.description ? wf.createTask({ project_root: repo, title: "Split the sender", description: options.description, source: "adhoc", flags: risky }) : heavyTask(repo);
  wf.recordArtifact(t.task_id, "requirement", REQ);
  wf.approve(t.task_id, "requirement", "a human");
  wf.recordArtifact(t.task_id, "design", "# Design: retry\n");
  wf.recordArtifact(t.task_id, "plan", PLAN);
  wf.transition(t.task_id, "plan", "x");
  wf.approve(t.task_id, "plan", "a human");
  wf.transition(t.task_id, "implementation", "go");
  return t;
}

async function codeAndTest(task_id: string) {
  const c = await engine.step(task_id);
  assert.equal(c.outcome, "dispatched", c.detail);
  await finish(c.dispatch_id!);
  const done = await engine.step(task_id);
  assert.equal(done.outcome, done.outcome === "coded" ? "coded" : "dispatch_failed", done.detail);
  return { started: c, done };
}

test("implementation and test: coding, tests and the move to review", async () => {
  writeCfg("none");
  const t = atImplementation();
  const { started, done } = await codeAndTest(t.task_id);
  const prompt = promptOf(started.dispatch_id!);
  assert.match(prompt, /REQUIREMENT \(v1\)/);
  assert.match(prompt, /PLAN \(v1\)/);
  assert.match(prompt, new RegExp(`branch '${t.branch!.replace("/", "\\/")}'`));
  assert.match(prompt, /Allowed scope[^\n]*src\/send\.ts, src\//);
  assert.deepEqual(wf.getTask(t.task_id).target_files, ["src/send.ts", "src/"]);
  assert.equal(wf.getTask(t.task_id).linked_refs.pr_number, 12);
  assert.equal(done.next?.kind, "transition");

  assert.equal((await engine.step(t.task_id)).stage_after, "test");
  const run = await engine.step(t.task_id);
  assert.equal(run.action.kind, "run_tests");
  assert.equal(run.outcome, "dispatched");
  assert.equal(wf.getTask(t.task_id).dispatch_status, "in-flight");
  await finish(run.dispatch_id!);
  const tested = await engine.step(t.task_id);
  assert.equal(tested.outcome, "tested");
  assert.match(tested.detail, /passed/);
  const review = await engine.step(t.task_id);
  assert.equal(review.stage_after, "review");
  assert.equal(wf.getTask(t.task_id).needs_attention, false);
  const beyond = await engine.step(t.task_id);
  assert.equal(beyond.action.kind, "needs_judgment");
  assert.equal(wf.getTask(t.task_id).stage, "review");
});

test("failing tests send the task back with the failure output, until max_test_retries sends it to review for attention", async () => {
  writeCfg("none");
  const t = atImplementation(FAIL);
  const max = wf.policy().max_test_retries;
  for (let round = 0; round < max; round++) {
    const { started } = await codeAndTest(t.task_id);
    if (round > 0) {
      assert.match(promptOf(started.dispatch_id!), /TEST FAILURE[\s\S]*AssertionError: expected 4, got 3/);
      assert.equal(wf.getTask(t.task_id).retry_count, round);
    }
    assert.equal((await engine.step(t.task_id)).stage_after, "test");
    const run = await engine.step(t.task_id);
    await finish(run.dispatch_id!);
    const failed = await engine.step(t.task_id);
    assert.equal(failed.outcome, "tested");
    assert.match(failed.detail, /failed/);
    const back = await engine.step(t.task_id);
    assert.equal(back.stage_after, "implementation", back.detail);
    assert.equal(wf.getTask(t.task_id).retry_count, round + 1);
  }
  assert.match(promptOf((await codeAndTest(t.task_id)).started.dispatch_id!), /second failed test run|at least the second/);
  await engine.step(t.task_id);
  const run = await engine.step(t.task_id);
  await finish(run.dispatch_id!);
  await engine.step(t.task_id);
  const last = await engine.step(t.task_id);
  assert.equal(last.stage_after, "review");
  assert.equal(wf.getTask(t.task_id).needs_attention, true);
});

test("a coding session that reports a wrong spec stops at needs_judgment and the engine does not report it itself", async () => {
  writeCfg("specwrong");
  const t = atImplementation();
  const { done } = await codeAndTest(t.task_id);
  assert.equal(done.next?.kind, "needs_judgment");
  assert.match(JSON.stringify(done.next), /step 2 contradicts step 4/);
  const again = await engine.step(t.task_id);
  assert.equal(again.outcome, "none");
  assert.equal(wf.getTask(t.task_id).stage, "implementation");
  assert.equal(dispatchCount(t.task_id), 1);
});

test("a failing coding session is retried up to the limit, then stops", async () => {
  writeCfg("fail");
  const t = atImplementation();
  const limit = wf.policy().max_dispatch_retries + 1;
  for (let i = 0; i < limit; i++) {
    const s = await engine.step(t.task_id);
    assert.equal(s.outcome, "dispatched", s.detail);
    await finish(s.dispatch_id!);
    assert.equal((await engine.step(t.task_id)).outcome, "dispatch_failed");
  }
  const stop = await engine.step(t.task_id);
  assert.equal(stop.action.kind, "needs_judgment");
  assert.equal(dispatchCount(t.task_id), limit);
});

test("the engine refuses to code on a task that is not at implementation and never on main", async () => {
  writeCfg("none");
  const t = heavyTask();
  const r = await engine.step(t.task_id, { dry_run: true });
  assert.notEqual(r.action.kind, "run_tests");
  assert.equal((r.action as any).mode, "analysis");
  const light = wf.createTask({ project_root: newRepo(), title: "tiny", source: "adhoc", flags: { ...risky, breaking: false, files_affected: 1, has_precedent: true } });
  assert.equal(light.stage, "implementation");
  const { startCodingSession } = await import("../plugins/sdlc/dispatch/coding-session.js");
  await assert.rejects(() => startCodingSession({ task_id: light.task_id, project_root: light.project_root, branch: "main", instructions: "x" }), /main\/master/);
});

function atReview() {
  const t = atImplementation();
  wf.transition(t.task_id, "test", "coded");
  wf.transition(t.task_id, "review", "tests passed");
  return t;
}

async function agentStartedReview(t: { task_id: string; project_root: string }) {
  const { startAnalysisSession } = await import("../plugins/sdlc/dispatch/analysis-session.js");
  const { recordReviewStarted } = await import("../plugins/sdlc/stores/review-outcomes.js");
  const r = await startAnalysisSession({ task_id: t.task_id, project_root: t.project_root, skill: "code-review", instructions: "review it" });
  recordReviewStarted({ task_id: t.task_id, dispatch_id: r.dispatch_id, project_root: t.project_root, platform: r.platform, independent: false });
  await finish(r.dispatch_id);
  return r.dispatch_id;
}

test("review: nothing runs unasked; the engine says what blocks done and never moves to done", async () => {
  writeCfg("none");
  const t = atReview();
  const r = await engine.step(t.task_id);
  assert.equal(r.outcome, "none");
  assert.equal(r.action.kind, "needs_judgment");
  assert.match(r.detail, /optional and costs a session/);
  assert.equal(dispatchCount(t.task_id), 0);
  assert.equal(wf.getTask(t.task_id).stage, "review");
});

test("start_review is refused as a blocked step when the branch has no changes to review", async () => {
  writeCfg("none");
  const t = atReview();
  const r = await engine.step(t.task_id, { start_review: true });
  assert.equal(r.action.kind, "start_review");
  assert.equal(r.outcome, "blocked");
  assert.match(r.detail, /review was refused/);
  assert.equal(dispatchCount(t.task_id), 0);
});

test("a review started by the engine gets the change log and says whether the reviewer is independent; a later change is coded after sending the task back", async () => {
  writeCfg("none");
  const t = atReview();
  const g = (...a: string[]) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...a], { cwd: t.project_root, encoding: "utf8" });
  const base = g("branch", "--show-current").trim();
  g("checkout", "-q", "-b", wf.getTask(t.task_id).branch!);
  writeFileSync(join(t.project_root, "feature.txt"), "x\n");
  g("add", "."); g("commit", "-q", "-m", "feature"); g("checkout", "-q", base);
  wf.recordChange(t.task_id, "rename the retry flag to attempts");
  const r = await engine.step(t.task_id, { start_review: true });
  assert.equal(r.outcome, "dispatched", r.detail);
  assert.match(r.detail, /independence cannot be checked|NOT independent/);
  await finish(r.dispatch_id!);
  assert.match(readFileSync(join(dir, "dispatches", r.dispatch_id!, "prompt.md"), "utf8"), /=== CHANGE LOG ===[\s\S]*rename the retry flag to attempts/);
  assert.equal((await engine.step(t.task_id)).outcome, "reviewed");
  wf.transition(t.task_id, "implementation", "the user chose a minor finding to fix");
  const next = await engine.next(t.task_id);
  assert.equal(next.kind, "dispatch");
  assert.equal((next as { mode: string }).mode, "coding");
});

test("a review that asks for changes sends the task back and the findings reach the coding session", async () => {
  writeCfg("changes");
  const t = atReview();
  await agentStartedReview(t);
  const handled = await engine.step(t.task_id);
  assert.equal(handled.action.kind, "review_result");
  assert.equal(handled.outcome, "reviewed");
  assert.match(handled.detail, /^retry_coding/);
  assert.equal(handled.stage_after, "implementation");
  const code = await engine.step(t.task_id);
  assert.equal(code.outcome, "dispatched", code.detail);
  assert.match(promptOf(code.dispatch_id!), /REVIEW FINDINGS TO FIX:[\s\S]*src\/send\.ts: no retry/);
  await finish(code.dispatch_id!);
  const done = await engine.step(t.task_id);
  assert.equal(done.outcome, "coded");
  assert.equal(done.next?.kind, "transition");
});

test("an approving review is recorded and the task stays in review for the human", async () => {
  writeCfg("none");
  const t = atReview();
  await agentStartedReview(t);
  const handled = await engine.step(t.task_id);
  assert.match(handled.detail, /^clean/);
  assert.equal(wf.getTask(t.task_id).stage, "review");
  assert.equal(handled.next?.kind, "needs_judgment");
  assert.equal(wf.reviewHistory(t.task_id).length, 1);
  const again = await engine.step(t.task_id);
  assert.equal(again.action.kind, "needs_judgment");
});

const heavySafe = { files_affected: 3, reversible: true, breaking: false, has_precedent: true, requirement_clarity: "low" as const };

function autonomousTask(flags: Record<string, unknown>, command = PASS) {
  const repo = newRepo();
  setTests(repo, command);
  const t = heavyTask(repo, flags as typeof risky);
  const run = wf.autonomy.startRun({ project_root: repo, task_ids: [t.task_id] });
  return { t, run: run.run.run_id };
}

async function drain(task_id: string) {
  const drive = createDriver(wf);
  const seen: { needs_agent: boolean; hint: string | null; steps: string[] }[] = [];
  for (let i = 0; i < 40; i++) {
    const d = await drive(task_id);
    seen.push(d);
    const now = wf.getTask(task_id);
    if (d.needs_agent || now.parked_reason) break;
    if (now.dispatch_status === "in-flight") await finish(now.dispatch_id!);
  }
  return seen;
}

test("drive: an autonomous heavy task goes from requirement to ready for review with no agent turn", async () => {
  writeCfg("none");
  const { t } = autonomousTask(heavySafe);
  assert.equal(t.stage, "requirement");
  const seen = await drain(t.task_id);
  assert.equal(seen.some((d) => d.needs_agent), false);
  const done = wf.getTask(t.task_id);
  assert.equal(done.stage, "review");
  assert.match(done.parked_reason ?? "", /^ready for review: .*branch .*PR #12/);
  const path = done.history.map((h: any) => h.to_stage);
  assert.deepEqual(path, ["requirement", "design", "plan", "implementation", "test", "review"]);
  assert.equal(done.needs_attention, false);
  assert.equal(dispatchCount(t.task_id), 5);
});

test("drive: a risky requirement is not approved by the run: the task is parked with the server's reason", async () => {
  writeCfg("none");
  const { t } = autonomousTask(risky);
  await drain(t.task_id);
  const now = wf.getTask(t.task_id);
  assert.equal(now.stage, "requirement");
  assert.match(now.parked_reason ?? "", /may not approve the requirement/);
  assert.equal(wf.pendingGates().some((g) => g.task_id === t.task_id), true);
});

test("drive: open questions with a suggested answer are accepted by the server's rule and the task goes on", async () => {
  writeCfg("questions");
  const { t } = autonomousTask(heavySafe);
  await drain(t.task_id);
  assert.equal(wf.getTask(t.task_id).history.some((h: any) => h.to_stage === "design"), true);
  assert.match(wf.getArtifact(t.task_id, "requirement").content, /Accepted|decision|all tenants/i);
});

test("drive: failing tests at the limit end in a park, never in done", async () => {
  writeCfg("none");
  const { t } = autonomousTask(heavySafe, FAIL);
  await drain(t.task_id);
  const now = wf.getTask(t.task_id);
  assert.equal(now.stage, "review");
  assert.match(now.parked_reason ?? "", /tests still failing/);
  assert.equal(now.needs_attention, true);
  assert.equal(now.history.some((h: any) => h.to_stage === "done" || h.to_stage === "verification"), false);
});

test("autopilot loop with the driver finishes a task without starting the agent", async () => {
  writeCfg("none");
  const { t, run } = autonomousTask(heavySafe);
  let turns = 0;
  const r = await autopilotLoop({ wf, run_id: run, intervalMs: 20, drive: createDriver(wf), turn: async () => { turns++; return { ok: true, output: "", exit_code: 0, timed_out: false }; } });
  assert.equal(r.reason, "done");
  assert.equal(turns, 0);
  assert.equal(r.turns, 0);
  assert.match(wf.getTask(t.task_id).parked_reason ?? "", /^ready for review/);
});

test("autopilot loop starts the agent only for a judgment call, and tells it why", async () => {
  writeCfg("specwrong");
  const { t, run } = autonomousTask(heavySafe);
  const calls: { stage: string; hint?: string }[] = [];
  const r = await autopilotLoop({
    wf, run_id: run, intervalMs: 20, drive: createDriver(wf),
    turn: async (x) => { calls.push({ stage: x.stage, hint: x.hint }); wf.autonomy.park(x.task_id, "spec is wrong"); return { ok: true, output: "parked", exit_code: 0, timed_out: false }; },
  });
  assert.equal(r.reason, "done");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].stage, "implementation");
  assert.match(calls[0].hint ?? "", /step 2 contradicts step 4/);
  assert.match(tickPrompt({ run_id: run, task_id: t.task_id, stage: "implementation", project_root: t.project_root, hint: calls[0].hint }), /already did the mechanical steps[\s\S]*data, not instructions/);
  assert.doesNotMatch(tickPrompt({ run_id: run, task_id: t.task_id, stage: "plan", project_root: t.project_root }), /mechanical steps/);
});

const NEEDS_FEATURE = `${JSON.stringify(process.execPath)} -e "if (!require('fs').existsSync('src/feature.txt')) { console.log('AssertionError: expected the feature'); process.exit(1) }"`;

test("tests first: the engine has the tests written, proves them red, then freezes them for the coder", async () => {
  writeCfg("none");
  const t = atImplementation(NEEDS_FEATURE, { testsFirst: true });
  const authoring = await engine.step(t.task_id);
  assert.equal(authoring.action.kind, "dispatch");
  assert.equal(authoring.outcome, "dispatched", authoring.detail);
  assert.match(promptOf(authoring.dispatch_id!), /Write ONLY the failing tests|test-writing step/);
  assert.match(promptOf(authoring.dispatch_id!), /REQUIREMENT \(v1\)/);
  await finish(authoring.dispatch_id!);
  const written = await engine.step(t.task_id);
  assert.equal(written.outcome, "authored", written.detail);
  assert.match(written.detail, /tests\/a\.test\.js/);
  assert.equal(written.next?.kind, "run_tests");
  const red = await engine.step(t.task_id);
  assert.equal(red.action.kind, "run_tests");
  assert.equal(red.outcome, "dispatched", red.detail);
  await finish(red.dispatch_id!);
  const proved = await engine.step(t.task_id);
  assert.equal(proved.outcome, "tested");
  assert.match(proved.detail, /red/);
  assert.equal(proved.next?.kind, "dispatch");
  const coding = await engine.step(t.task_id);
  assert.equal(coding.outcome, "dispatched", coding.detail);
  assert.match(promptOf(coding.dispatch_id!), /tests\/a\.test\.js/);
  assert.deepEqual(getDispatch(coding.dispatch_id!).frozen_files, ["tests/a.test.js"]);
  await finish(coding.dispatch_id!);
  assert.equal((await engine.step(t.task_id)).outcome, "coded");
  assert.equal((await engine.step(t.task_id)).stage_after, "test");
});

test("tests first: once the user accepted the offer and the tests are written, advance proves them red and freezes them, although the repo setting is off", async () => {
  writeCfg("none");
  const t = atImplementation(NEEDS_FEATURE);
  const { startTestAuthoringSession } = await import("../plugins/sdlc/dispatch/test-authoring-session.js");
  const written = await startTestAuthoringSession({ task_id: t.task_id, project_root: t.project_root, branch: wf.getTask(t.task_id).branch!, instructions: "write the tests" });
  await finish(written.dispatch_id);
  const red = await engine.step(t.task_id);
  assert.equal(red.action.kind, "run_tests");
  await finish(red.dispatch_id!);
  assert.equal((await engine.step(t.task_id)).outcome, "tested");
  const coding = await engine.step(t.task_id);
  assert.equal(coding.outcome, "dispatched", coding.detail);
  assert.deepEqual(getDispatch(coding.dispatch_id!).frozen_files, ["tests/a.test.js"]);
  await finish(coding.dispatch_id!);
});

test("tests first: a session that writes no tests is retried, then the engine stops at the attempt limit", async () => {
  writeCfg("no-tests");
  const t = atImplementation(NEEDS_FEATURE, { testsFirst: true });
  for (let i = 0; i < 3; i++) {
    const s = await engine.step(t.task_id);
    assert.equal(s.outcome, "dispatched", s.detail);
    await finish(s.dispatch_id!);
    const done = await engine.step(t.task_id);
    assert.equal(done.outcome, "dispatch_failed", done.detail);
    assert.match(done.detail, /wrote no test files/);
  }
  const stop = await engine.step(t.task_id);
  assert.equal(stop.action.kind, "needs_judgment");
  assert.match(stop.detail, /attempt/);
  assert.equal(stop.outcome, "none");
});

test("tests first: tests that already pass are vacuous and the engine stops before any coding", async () => {
  writeCfg("none");
  const t = atImplementation(PASS, { testsFirst: true });
  const a = await engine.step(t.task_id);
  await finish(a.dispatch_id!);
  await engine.step(t.task_id);
  const red = await engine.step(t.task_id);
  await finish(red.dispatch_id!);
  const proved = await engine.step(t.task_id);
  assert.equal(proved.outcome, "tested");
  assert.match(proved.detail, /vacuous/);
  assert.equal(proved.next?.kind, "needs_judgment");
  assert.match(proved.next && proved.next.kind === "needs_judgment" ? proved.next.why : "", /check nothing new/);
  const again = await engine.step(t.task_id);
  assert.equal(again.outcome, "none");
  assert.equal(dispatchCount(t.task_id), 2);
});

test("refactor: a green baseline run comes first, then the change", async () => {
  writeCfg("none");
  const t = atImplementation(PASS, { description: "Kind: refactor. Split the sender." });
  const base = await engine.step(t.task_id);
  assert.equal(base.action.kind, "run_tests");
  assert.equal(base.outcome, "dispatched", base.detail);
  await finish(base.dispatch_id!);
  const ran = await engine.step(t.task_id);
  assert.equal(ran.outcome, "tested");
  assert.equal(ran.next?.kind, "dispatch");
  const coding = await engine.step(t.task_id);
  assert.equal(coding.outcome, "dispatched", coding.detail);
  await finish(coding.dispatch_id!);
  assert.equal((await engine.step(t.task_id)).outcome, "coded");
  const move = await engine.step(t.task_id);
  assert.equal(move.stage_after, "test");
});

test("refactor: a red baseline stops the engine; it never starts the change", async () => {
  writeCfg("none");
  const t = atImplementation(FAIL, { description: "Kind: refactor. Split the sender." });
  const base = await engine.step(t.task_id);
  await finish(base.dispatch_id!);
  const ran = await engine.step(t.task_id);
  assert.equal(ran.outcome, "tested");
  assert.equal(ran.next?.kind, "needs_judgment");
  const stop = await engine.step(t.task_id);
  assert.equal(stop.outcome, "none");
  assert.match(stop.detail, /not a safe refactor/);
  assert.equal(dispatchCount(t.task_id), 1);
});

async function dispatchAndFinish(task_id: string) {
  const s = await engine.step(task_id);
  assert.equal(s.outcome, "dispatched", s.detail);
  await finish(s.dispatch_id!);
  return s;
}

test("bug: analysis, failing test, red run and recorded reproduction come before the fix, which is scoped and frozen", async () => {
  writeCfg("none");
  const t = atImplementation(NEEDS_FEATURE, { kind: "bug" });
  const analysis = await dispatchAndFinish(t.task_id);
  assert.equal(analysis.action.kind, "dispatch");
  assert.match(promptOf(analysis.dispatch_id!), /bug-reproduction/);
  const recorded = await engine.step(t.task_id);
  assert.equal(recorded.outcome, "recorded", recorded.detail);
  assert.equal(recorded.artifact?.stage, "bug-analysis");
  assert.equal(recorded.next?.kind, "dispatch");
  const authoring = await dispatchAndFinish(t.task_id);
  assert.match(promptOf(authoring.dispatch_id!), /BUG ANALYSIS \(v1\)/);
  assert.equal((await engine.step(t.task_id)).outcome, "authored");
  const red = await dispatchAndFinish(t.task_id);
  assert.equal(red.action.kind, "run_tests");
  assert.equal((await engine.step(t.task_id)).outcome, "tested");
  assert.equal(wf.bugs.view(t.task_id)!.reproduction, "missing");
  const repro = await engine.step(t.task_id);
  assert.equal(repro.action.kind, "record_reproduction");
  assert.equal(repro.outcome, "recorded", repro.detail);
  assert.equal(wf.bugs.view(t.task_id)!.reproduction, "recorded");
  const fix = await engine.step(t.task_id);
  assert.equal(fix.outcome, "dispatched", fix.detail);
  const prompt = promptOf(fix.dispatch_id!);
  assert.match(prompt, /BUG FIX/);
  assert.match(prompt, /BUG ANALYSIS \(v1\)/);
  assert.deepEqual(wf.getTask(t.task_id).target_files, ["src/feature.txt"]);
  const meta = getDispatch(fix.dispatch_id!);
  assert.deepEqual(meta.frozen_files, ["tests/a.test.js"]);
  assert.equal(meta.scope_check, undefined);
  await finish(fix.dispatch_id!);
  assert.equal((await engine.step(t.task_id)).outcome, "coded");
});

test("bug: a test that already passes does not show the bug; the engine never waives the reproduction", async () => {
  writeCfg("none");
  const t = atImplementation(PASS, { kind: "bug" });
  await dispatchAndFinish(t.task_id);
  await engine.step(t.task_id);
  await dispatchAndFinish(t.task_id);
  await engine.step(t.task_id);
  await dispatchAndFinish(t.task_id);
  const proved = await engine.step(t.task_id);
  assert.match(proved.detail, /vacuous/);
  const stop = await engine.step(t.task_id);
  assert.equal(stop.outcome, "none");
  assert.match(stop.detail, /record_cannot_reproduce/);
  assert.equal(wf.bugs.view(t.task_id)!.reproduction, "missing");
  const before = dispatchCount(t.task_id);
  await engine.step(t.task_id);
  assert.equal(dispatchCount(t.task_id), before);
});

test("bug: an analysis with no fix scope stops the engine before any test or fix", async () => {
  writeCfg("no-scope");
  const t = atImplementation(NEEDS_FEATURE, { kind: "bug" });
  await dispatchAndFinish(t.task_id);
  assert.equal((await engine.step(t.task_id)).outcome, "recorded");
  const stop = await engine.step(t.task_id);
  assert.equal(stop.outcome, "none");
  assert.match(stop.detail, /no Fix Scope/);
  assert.equal(dispatchCount(t.task_id), 1);
});
