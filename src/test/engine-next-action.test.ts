import { test } from "node:test";
import assert from "node:assert/strict";
import { nextAction, taskKind, type Action, type Artifacts, type EnginePolicy, type TaskState, type WorkState } from "../plugins/sdlc/engine/next-action.js";
import { BUILDERS, type InstructionInput } from "../plugins/sdlc/engine/instructions.js";

const policy: EnginePolicy = { pipeline: ["requirement", "design", "plan"], after_pipeline: "implementation", max_attempts: 3 };
const clear = { state: "passed" as const, problems: [] as string[] };

const work = (over: Partial<WorkState> = {}): WorkState => ({
  branch: "story/x", branch_error: null, retry_count: 0, max_test_retries: 3, tests_first: false, test_command: true,
  coding: null, tests: null, authoring: null, red: null, baseline: null, bug: null, coded_before: false, failed_tests_output: null, review_feedback: null, ...over,
});
const coded = (over: Partial<NonNullable<WorkState["coding"]>> = {}) => ({
  dispatch_id: "d_c", status: "completed" as const, success: true, error: null, summary: "edited", spec_wrong: false, spec_issue: null,
  needs_clarification: false, question: null, frozen_test_violation: [] as string[], ...over,
});
const ran = (passed: boolean | null, error: string | null = null) => ({ dispatch_id: "d_t", status: (passed ? "completed" : "failed") as "completed" | "failed", passed, error });

function state(over: Partial<TaskState> = {}): TaskState {
  return {
    task_id: "task_1", stage: "requirement", terminal: false, parked_reason: null, autonomous: false, kind: "feature",
    dispatch_id: null, dispatch_status: null, last_dispatch: null, attempts: 0, work: work(), review: { pending: null, requested: false, done_block: null },
    gates: { requirement: clear, test_levels: { state: "off", problems: [] }, approval: { required: false, approved: false } },
    ...over,
  };
}
const doc = (version = 1, open_questions: { id: string; question: string }[] = []) => ({ version, open_questions });
const failedDispatch = (over: Partial<NonNullable<TaskState["last_dispatch"]>> = {}) => ({ dispatch_id: "d_1", status: "failed" as const, error: "exited with code 1", read_only_violation: [], ...over });

interface Row { name: string; state: Partial<TaskState>; artifacts: Artifacts; policy?: Partial<EnginePolicy>; expect: Partial<Action> & { kind: Action["kind"] }; match?: RegExp }

const rows: Row[] = [
  { name: "a finished task is done", state: { stage: "done", terminal: true }, artifacts: {}, expect: { kind: "done" } },
  { name: "a parked task needs judgment, even with work waiting", state: { parked_reason: "no suggested answer" }, artifacts: {}, expect: { kind: "needs_judgment" }, match: /parked: no suggested answer/ },
  { name: "a stage after review is not driven yet", state: { stage: "verification" }, artifacts: { requirement: doc(), design: doc(), plan: doc() }, expect: { kind: "needs_judgment" }, match: /outside the requirement, design, plan, implementation, test and review stages/ },
  { name: "a stage in the pipeline without a skill needs judgment", state: { stage: "triage" }, artifacts: {}, policy: { pipeline: ["triage"] }, expect: { kind: "needs_judgment" }, match: /no skill for stage 'triage'/ },
  { name: "an investigation task has no pipeline", state: { kind: "investigation" }, artifacts: {}, expect: { kind: "needs_judgment" }, match: /investigation/ },
  { name: "no requirement yet: dispatch the requirement skill with no inputs", state: {}, artifacts: {}, expect: { kind: "dispatch", stage: "requirement", skill: "requirement-analysis", inputs: [], feedback: [] } },
  { name: "no design yet: dispatch it with the requirement as input", state: { stage: "design" }, artifacts: { requirement: doc(2) }, expect: { kind: "dispatch", stage: "design", skill: "design-analysis", inputs: [{ stage: "requirement", version: 2 }] } },
  { name: "no plan yet: dispatch it with requirement and design", state: { stage: "plan" }, artifacts: { requirement: doc(1), design: doc(3) }, expect: { kind: "dispatch", stage: "plan", skill: "plan-creation", inputs: [{ stage: "requirement", version: 1 }, { stage: "design", version: 3 }] } },
  { name: "a missing earlier document is left out of the inputs", state: { stage: "plan" }, artifacts: { requirement: doc(1) }, expect: { kind: "dispatch", stage: "plan", inputs: [{ stage: "requirement", version: 1 }] } },
  { name: "a dispatch in flight is waited for", state: { dispatch_id: "d_9", dispatch_status: "in-flight" }, artifacts: {}, expect: { kind: "wait_dispatch", dispatch_id: "d_9" } },
  { name: "a dispatch in flight is waited for even when a document exists", state: { dispatch_id: "d_9", dispatch_status: "in-flight" }, artifacts: { requirement: doc() }, expect: { kind: "wait_dispatch", dispatch_id: "d_9" } },
  { name: "a failed dispatch is retried while attempts remain", state: { dispatch_id: "d_1", dispatch_status: "failed", last_dispatch: failedDispatch(), attempts: 2 }, artifacts: {}, expect: { kind: "dispatch", stage: "requirement" } },
  { name: "a failed dispatch at the attempt limit needs judgment", state: { dispatch_id: "d_1", dispatch_status: "failed", last_dispatch: failedDispatch(), attempts: 3 }, artifacts: {}, expect: { kind: "needs_judgment" }, match: /3 dispatch attempt\(s\).*limit 3.*exited with code 1/ },
  { name: "a read-only violation is untrusted and never retried", state: { dispatch_id: "d_1", dispatch_status: "failed", last_dispatch: failedDispatch({ read_only_violation: ["oops.txt"] }), attempts: 1 }, artifacts: {}, expect: { kind: "needs_judgment" }, match: /read-only.*oops\.txt.*untrusted/s },
  { name: "a read-only violation stops even when an older document exists", state: { last_dispatch: failedDispatch({ read_only_violation: ["a.txt"] }) }, artifacts: { requirement: doc() }, expect: { kind: "needs_judgment" }, match: /untrusted/ },
  { name: "open questions wait for the human", state: {}, artifacts: { requirement: doc(1, [{ id: "Q1", question: "which tenant?" }]) }, expect: { kind: "await_human_answer", stage: "requirement", questions: [{ id: "Q1", question: "which tenant?" }] } },
  { name: "open questions come before a failed requirement gate", state: { gates: { requirement: { state: "failed", problems: ["1 open question(s) are unanswered: Q1"] }, test_levels: { state: "off", problems: [] }, approval: { required: false, approved: false } } }, artifacts: { requirement: doc(1, [{ id: "Q1", question: "x" }]) }, expect: { kind: "await_human_answer" } },
  { name: "a failed requirement gate dispatches a revision with the problems", state: { gates: { requirement: { state: "failed", problems: ["no acceptance criteria"] }, test_levels: { state: "off", problems: [] }, approval: { required: false, approved: false } }, attempts: 1 }, artifacts: { requirement: doc() }, expect: { kind: "dispatch", stage: "requirement", feedback: ["no acceptance criteria"] } },
  { name: "a failed requirement gate at the attempt limit needs judgment", state: { gates: { requirement: { state: "failed", problems: ["no acceptance criteria"] }, test_levels: { state: "off", problems: [] }, approval: { required: false, approved: false } }, attempts: 3 }, artifacts: { requirement: doc() }, expect: { kind: "needs_judgment" }, match: /still open: no acceptance criteria/ },
  { name: "a waived requirement gate does not block", state: { gates: { requirement: { state: "waived", problems: ["x"] }, test_levels: { state: "off", problems: [] }, approval: { required: false, approved: false } } }, artifacts: { requirement: doc() }, expect: { kind: "transition", target: "design" } },
  { name: "a clean requirement moves to design", state: {}, artifacts: { requirement: doc() }, expect: { kind: "transition", target: "design" } },
  { name: "a clean design moves to plan", state: { stage: "design" }, artifacts: { requirement: doc(), design: doc() }, expect: { kind: "transition", target: "plan" } },
  { name: "a plan that fails the test levels gate is revised with the problems", state: { stage: "plan", gates: { requirement: clear, test_levels: { state: "failed", problems: ["AC2 has no test"] }, approval: { required: true, approved: false } } }, artifacts: { requirement: doc(), design: doc(), plan: doc() }, expect: { kind: "dispatch", stage: "plan", feedback: ["AC2 has no test"] } },
  { name: "a plan waiting for approval waits for the human", state: { stage: "plan", gates: { requirement: clear, test_levels: { state: "passed", problems: [] }, approval: { required: true, approved: false } } }, artifacts: { requirement: doc(), design: doc(), plan: doc() }, expect: { kind: "await_human_approval", stage: "plan" } },
  { name: "an approved plan moves to implementation", state: { stage: "plan", gates: { requirement: clear, test_levels: { state: "passed", problems: [] }, approval: { required: true, approved: true } } }, artifacts: { requirement: doc(), design: doc(), plan: doc() }, expect: { kind: "transition", target: "implementation" } },
  { name: "a plan with no gate required moves to implementation", state: { stage: "plan" }, artifacts: { requirement: doc(), design: doc(), plan: doc() }, expect: { kind: "transition", target: "implementation" } },
  { name: "an autonomous task waits for approval like any other", state: { stage: "plan", autonomous: true, gates: { requirement: clear, test_levels: { state: "off", problems: [] }, approval: { required: true, approved: false } } }, artifacts: { requirement: doc(), design: doc(), plan: doc() }, expect: { kind: "await_human_approval" } },
  { name: "implementation with no coding session dispatches one with the requirement and plan", state: { stage: "implementation" }, artifacts: { requirement: doc(1), plan: doc(2) }, expect: { kind: "dispatch", stage: "implementation", mode: "coding", skill: null, inputs: [{ stage: "requirement", version: 1 }, { stage: "plan", version: 2 }], feedback: [] } },
  { name: "a light task with no documents still gets a coding session", state: { stage: "implementation" }, artifacts: {}, expect: { kind: "dispatch", mode: "coding", inputs: [] } },
  { name: "after a failed test run the coding session gets the failure output", state: { stage: "implementation", work: work({ retry_count: 1, failed_tests_output: "AssertionError: 3 !== 4" }) }, artifacts: { plan: doc() }, expect: { kind: "dispatch", mode: "coding", feedback: ["the last test run failed:\nAssertionError: 3 !== 4"] } },
  { name: "a failed coding session is retried while attempts remain", state: { stage: "implementation", attempts: 1, work: work({ coding: coded({ status: "failed", success: false, error: "timed out" }) }) }, artifacts: {}, expect: { kind: "dispatch", mode: "coding" } },
  { name: "a failed coding session at the attempt limit needs judgment", state: { stage: "implementation", attempts: 3, work: work({ coding: coded({ status: "failed", success: false }) }) }, artifacts: {}, expect: { kind: "needs_judgment" }, match: /3 dispatch attempt/ },
  { name: "a coding session that reports success moves to test", state: { stage: "implementation", work: work({ coding: coded() }) }, artifacts: {}, expect: { kind: "transition", target: "test" } },
  { name: "a spec_wrong report is the agent's call", state: { stage: "implementation", work: work({ coding: coded({ spec_wrong: true, success: false, spec_issue: "step 2 contradicts step 4" }) }) }, artifacts: {}, expect: { kind: "needs_judgment" }, match: /wrong: step 2 contradicts step 4.*report_spec_wrong/ },
  { name: "a coding question is the human's", state: { stage: "implementation", work: work({ coding: coded({ needs_clarification: true, question: "which UserService?" }) }) }, artifacts: {}, expect: { kind: "needs_judgment" }, match: /which UserService/ },
  { name: "an edited frozen test needs judgment", state: { stage: "implementation", work: work({ coding: coded({ status: "failed", success: false, frozen_test_violation: ["tests/a.test.js"] }) }) }, artifacts: {}, expect: { kind: "needs_judgment" }, match: /frozen test/ },
  { name: "tests_first: no tests written yet, so the test-writing session starts", state: { stage: "implementation", work: work({ tests_first: true }) }, artifacts: { requirement: doc(), plan: doc() }, expect: { kind: "dispatch", mode: "authoring", skill: null } },
  { name: "tests_first: a failed test-writing session is retried", state: { stage: "implementation", work: work({ tests_first: true, authoring: { dispatch_id: "d_a", status: "failed", frozen_files: 0, scope_violation: [], error: "wrote no test files" } }) }, artifacts: {}, expect: { kind: "dispatch", mode: "authoring" } },
  { name: "tests_first: a session that froze nothing is retried", state: { stage: "implementation", work: work({ tests_first: true, authoring: { dispatch_id: "d_a", status: "completed", frozen_files: 0, scope_violation: [], error: null } }) }, artifacts: {}, expect: { kind: "dispatch", mode: "authoring" } },
  { name: "tests_first: stray files need judgment", state: { stage: "implementation", work: work({ tests_first: true, authoring: { dispatch_id: "d_a", status: "completed", frozen_files: 1, scope_violation: ["stub.js"], error: null } }) }, artifacts: {}, expect: { kind: "needs_judgment" }, match: /stub\.js/ },
  { name: "tests_first: tests written, run them expecting a failure", state: { stage: "implementation", work: work({ tests_first: true, authoring: { dispatch_id: "d_a", status: "completed" as const, frozen_files: 1, scope_violation: [] as string[], error: null } }) }, artifacts: {}, expect: { kind: "run_tests", expect_fail: true } },
  { name: "tests_first: vacuous tests need judgment", state: { stage: "implementation", work: work({ tests_first: true, authoring: { dispatch_id: "d_a", status: "completed" as const, frozen_files: 1, scope_violation: [] as string[], error: null }, red: { dispatch_id: "d_r", status: "completed" as const, verdict: "vacuous", error: null } }) }, artifacts: {}, expect: { kind: "needs_judgment" }, match: /check nothing new/ },
  { name: "tests_first: broken tests need judgment", state: { stage: "implementation", work: work({ tests_first: true, authoring: { dispatch_id: "d_a", status: "completed" as const, frozen_files: 1, scope_violation: [] as string[], error: null }, red: { dispatch_id: "d_r", status: "completed" as const, verdict: "broken", error: null } }) }, artifacts: {}, expect: { kind: "needs_judgment" }, match: /could not run/ },
  { name: "tests_first: red tests start the coding session with the tests frozen", state: { stage: "implementation", work: work({ tests_first: true, authoring: { dispatch_id: "d_a", status: "completed" as const, frozen_files: 1, scope_violation: [] as string[], error: null }, red: { dispatch_id: "d_r", status: "completed" as const, verdict: "red", error: null } }) }, artifacts: { requirement: doc(), plan: doc() }, expect: { kind: "dispatch", mode: "coding", frozen_from: "d_a" } },
  { name: "tests_first does not apply to a refactor", state: { stage: "implementation", kind: "refactor", work: work({ tests_first: true, baseline: { dispatch_id: "d_b", status: "completed", passed: true, error: null } }) }, artifacts: {}, expect: { kind: "dispatch", mode: "coding" } },
  { name: "a bug with no analysis starts the bug-reproduction skill", state: { stage: "implementation", kind: "bug", work: work({ bug: { reproduction: "missing", repro_dispatch_id: null, hotfix: false, fix_scope: ["src/a.ts"] } }) }, artifacts: { requirement: doc() }, expect: { kind: "dispatch", stage: "bug-analysis", skill: "bug-reproduction", inputs: [{ stage: "requirement", version: 1 }] } },
  { name: "a bug analysis without a fix scope needs judgment", state: { stage: "implementation", kind: "bug", work: work({ bug: { reproduction: "missing", repro_dispatch_id: null, hotfix: false, fix_scope: [] } }) }, artifacts: { "bug-analysis": doc() }, expect: { kind: "needs_judgment" }, match: /no Fix Scope/ },
  { name: "a bug analysis that changed files is untrusted", state: { stage: "implementation", kind: "bug", last_dispatch: failedDispatch({ status: "completed", read_only_violation: ["x.ts"] }), work: work({ bug: { reproduction: "missing", repro_dispatch_id: null, hotfix: false, fix_scope: ["src/a.ts"] } }) }, artifacts: {}, expect: { kind: "needs_judgment" }, match: /read-only/ },
  { name: "a bug without a reproduction has the test written", state: { stage: "implementation", kind: "bug", work: work({ bug: { reproduction: "missing", repro_dispatch_id: null, hotfix: false, fix_scope: ["src/a.ts"] } }) }, artifacts: { "bug-analysis": doc() }, expect: { kind: "dispatch", mode: "authoring" } },
  { name: "a bug test is run expecting a failure", state: { stage: "implementation", kind: "bug", work: work({ bug: { reproduction: "missing", repro_dispatch_id: null, hotfix: false, fix_scope: ["src/a.ts"] }, authoring: { dispatch_id: "d_a", status: "completed" as const, frozen_files: 1, scope_violation: [] as string[], error: null } }) }, artifacts: { "bug-analysis": doc() }, expect: { kind: "run_tests", expect_fail: true } },
  { name: "a vacuous bug test is not the bug", state: { stage: "implementation", kind: "bug", work: work({ bug: { reproduction: "missing", repro_dispatch_id: null, hotfix: false, fix_scope: ["src/a.ts"] }, authoring: { dispatch_id: "d_a", status: "completed" as const, frozen_files: 1, scope_violation: [] as string[], error: null }, red: { dispatch_id: "d_r", status: "completed" as const, verdict: "vacuous", error: null } }) }, artifacts: { "bug-analysis": doc() }, expect: { kind: "needs_judgment" }, match: /do not show the bug|does not show|show the bug/ },
  { name: "a red bug test is recorded as the reproduction", state: { stage: "implementation", kind: "bug", work: work({ bug: { reproduction: "missing", repro_dispatch_id: null, hotfix: false, fix_scope: ["src/a.ts"] }, authoring: { dispatch_id: "d_a", status: "completed" as const, frozen_files: 1, scope_violation: [] as string[], error: null }, red: { dispatch_id: "d_r", status: "completed" as const, verdict: "red", error: null } }) }, artifacts: { "bug-analysis": doc() }, expect: { kind: "record_reproduction", test_dispatch_id: "d_a", run_dispatch_id: "d_r" } },
  { name: "a recorded reproduction freezes the test for the fix", state: { stage: "implementation", kind: "bug", work: work({ bug: { reproduction: "recorded", repro_dispatch_id: "d_a", hotfix: false, fix_scope: ["src/a.ts"] } }) }, artifacts: { requirement: doc(), "bug-analysis": doc() }, expect: { kind: "dispatch", mode: "coding", frozen_from: "d_a" } },
  { name: "a waived reproduction is fixed without a frozen test", state: { stage: "implementation", kind: "bug", work: work({ bug: { reproduction: "waived", repro_dispatch_id: null, hotfix: false, fix_scope: ["src/a.ts"] } }) }, artifacts: { requirement: doc(), "bug-analysis": doc() }, expect: { kind: "dispatch", mode: "coding" } },
  { name: "a refactor runs the baseline tests before any change", state: { stage: "implementation", kind: "refactor" }, artifacts: {}, expect: { kind: "run_tests" } },
  { name: "a refactor with a red baseline is not safe", state: { stage: "implementation", kind: "refactor", work: work({ baseline: ran(false) }) }, artifacts: {}, expect: { kind: "needs_judgment" }, match: /already red/ },
  { name: "a refactor with a green baseline is coded", state: { stage: "implementation", kind: "refactor", work: work({ baseline: ran(true) }) }, artifacts: { requirement: doc(), plan: doc() }, expect: { kind: "dispatch", mode: "coding" } },
  { name: "a refactor after its first coding session does not re-run the baseline", state: { stage: "implementation", kind: "refactor", work: work({ coded_before: true, retry_count: 1 }) }, artifacts: { requirement: doc(), plan: doc() }, expect: { kind: "dispatch", mode: "coding" } },
  { name: "a task with a branch error is not dispatched", state: { stage: "implementation", work: work({ branch: null, branch_error: "bad pattern" }) }, artifacts: {}, expect: { kind: "needs_judgment" }, match: /bad pattern/ },
  { name: "a coding session in flight is waited for", state: { stage: "implementation", dispatch_id: "d_c", dispatch_status: "in-flight" }, artifacts: {}, expect: { kind: "wait_dispatch", dispatch_id: "d_c" } },
  { name: "test stage with no run starts the tests", state: { stage: "test" }, artifacts: {}, expect: { kind: "run_tests" } },
  { name: "test stage without a test command needs judgment", state: { stage: "test", work: work({ test_command: false }) }, artifacts: {}, expect: { kind: "needs_judgment" }, match: /no test command/ },
  { name: "passing tests move to review", state: { stage: "test", work: work({ tests: ran(true) }) }, artifacts: {}, expect: { kind: "transition", target: "review" } },
  { name: "failing tests go back to implementation while retries remain", state: { stage: "test", work: work({ tests: ran(false), retry_count: 1 }) }, artifacts: {}, expect: { kind: "transition", target: "implementation" } },
  { name: "failing tests at max_test_retries go to review flagged for attention", state: { stage: "test", work: work({ tests: ran(false), retry_count: 3 }) }, artifacts: {}, expect: { kind: "transition", target: "review", needs_attention: true } },
  { name: "a test run that could not complete needs judgment", state: { stage: "test", work: work({ tests: ran(null, "could not start") }) }, artifacts: {}, expect: { kind: "needs_judgment" }, match: /could not start/ },
  { name: "a review with nothing pending only offers the optional review", state: { stage: "review" }, artifacts: {}, expect: { kind: "needs_judgment" }, match: /nothing blocks done.*optional and costs a session/s },
  { name: "a review blocked from done says why", state: { stage: "review", review: { pending: null, requested: false, done_block: "ci_gate is on: no CI result yet" } }, artifacts: {}, expect: { kind: "needs_judgment" }, match: /no CI result yet/ },
  { name: "start_review starts the independent review", state: { stage: "review", review: { pending: null, requested: true, done_block: null } }, artifacts: {}, expect: { kind: "start_review" } },
  { name: "start_review is ignored in an autonomous run", state: { stage: "review", autonomous: true, review: { pending: null, requested: true, done_block: null } }, artifacts: {}, expect: { kind: "needs_judgment" } },
  { name: "a review still running is waited for", state: { stage: "review", review: { pending: { dispatch_id: "d_r", running: true }, requested: true, done_block: null } }, artifacts: {}, expect: { kind: "wait_dispatch", dispatch_id: "d_r" } },
  { name: "a finished review is handled by the server", state: { stage: "review", review: { pending: { dispatch_id: "d_r", running: false }, requested: false, done_block: null } }, artifacts: {}, expect: { kind: "review_result", dispatch_id: "d_r" } },
  { name: "findings of a review that asked for changes go into the coding session", state: { stage: "implementation", work: work({ review_feedback: "REVIEW FINDINGS TO FIX:\n1. no retry" }) }, artifacts: { plan: doc() }, expect: { kind: "dispatch", mode: "coding", feedback: ["REVIEW FINDINGS TO FIX:\n1. no retry"] } },
  { name: "a test run in flight is waited for", state: { stage: "test", dispatch_id: "d_t", dispatch_status: "in-flight" }, artifacts: {}, expect: { kind: "wait_dispatch", dispatch_id: "d_t" } },
];

for (const r of rows) {
  test(`nextAction: ${r.name}`, () => {
    const a = nextAction(state(r.state), { ...policy, ...r.policy }, r.artifacts);
    assert.deepEqual(Object.fromEntries(Object.entries(a).filter(([k]) => k in r.expect)), r.expect);
    if (r.match) assert.match(JSON.stringify(a), r.match);
  });
}

test("nextAction never targets verification, whatever the state", () => {
  const stages = ["requirement", "design", "plan", "implementation", "test", "verification", "review", "done"];
  const passed = { dispatch_id: "d_t", status: "completed" as const, passed: true, error: null };
  for (const stage of stages) for (const autonomous of [false, true]) for (const approved of [false, true]) {
    const a = nextAction(state({ stage, autonomous, work: work({ coding: coded(), tests: passed }), gates: { requirement: clear, test_levels: { state: "off", problems: [] }, approval: { required: true, approved } } }), policy, { requirement: doc(), design: doc(), plan: doc() });
    if (a.kind === "transition") assert.notEqual(a.target, "verification", `${stage} autonomous=${autonomous}`);
  }
  const odd = nextAction(state({ stage: "plan" }), { ...policy, after_pipeline: "verification" }, { requirement: doc(), design: doc(), plan: doc() });
  assert.equal(odd.kind, "needs_judgment");
  assert.match(JSON.stringify(odd), /never moves a task into verification/);
});

test("nextAction does not read its inputs: the same state gives the same action", () => {
  const s = state();
  const first = nextAction(s, policy, {});
  assert.deepEqual(nextAction(s, policy, {}), first);
  assert.deepEqual(s, state());
});

test("taskKind reads the bug column and the Kind: marker of the description", () => {
  assert.equal(taskKind("feature", null), "feature");
  assert.equal(taskKind("bug", null), "bug");
  assert.equal(taskKind("feature", "Kind: refactor. Split the parser."), "refactor");
  assert.equal(taskKind("feature", "Kind: investigation. Why is it slow?"), "investigation");
  assert.equal(taskKind("feature", "A story that mentions Kind: refactor later"), "feature");
});

const base: InstructionInput = {
  task: { title: "Retry webhooks", description: "Retry a failed send 3 times", kind: "feature", flags: { files_affected: 4, reversible: true, breaking: true, has_precedent: false, requirement_clarity: "low" } },
  prior: [], changes: [], feedback: [], previous: null, testLevels: false,
};

test("requirement instructions carry the ticket, the flags and the kind lines", () => {
  const text = BUILDERS.requirement({ ...base, task: { ...base.task, kind: "bug" } });
  assert.match(text, /Title: Retry webhooks/);
  assert.match(text, /breaking=true/);
  assert.match(text, /observed behaviour, the expected behaviour and the exact steps to reproduce/);
  assert.doesNotMatch(BUILDERS.requirement(base), /KIND/);
  assert.match(BUILDERS.requirement({ ...base, task: { ...base.task, kind: "refactor" } }), /behaviour is unchanged/);
});

test("design and plan instructions embed the earlier documents as labelled data", () => {
  const prior = [{ stage: "requirement", version: 2, content: "# Requirement: x\n1. a" }, { stage: "design", version: 1, content: "# Design: y" }];
  const plan = BUILDERS.plan({ ...base, prior });
  assert.match(plan, /=== REQUIREMENT \(v2\) ===\n# Requirement: x/);
  assert.match(plan, /=== DESIGN \(v1\) ===/);
  assert.match(BUILDERS.design({ ...base, prior: prior.slice(0, 1) }), /database page \(db-<name>\.md\)/);
  assert.doesNotMatch(BUILDERS.design({ ...base, prior: prior.slice(0, 1) }), /=== DESIGN/);
});

test("the plan gets the test levels line only when the repo uses them, and the change log when there is one", () => {
  assert.doesNotMatch(BUILDERS.plan(base), /TEST LEVELS/);
  assert.match(BUILDERS.plan({ ...base, testLevels: true }), /TEST LEVELS: the repo uses test levels/);
  assert.match(BUILDERS.plan({ ...base, changes: [{ request: "rename x to y", affects: "src/a.ts" }] }), /CHANGE LOG[\s\S]*1\. rename x to y \(affects: src\/a\.ts\)/);
  assert.doesNotMatch(BUILDERS.plan(base), /CHANGE LOG/);
});

test("a revision carries the previous document and the server's findings", () => {
  const text = BUILDERS.requirement({ ...base, feedback: ["no acceptance criteria"], previous: { stage: "requirement", version: 1, content: "# Requirement: old" } });
  assert.match(text, /PREVIOUS REQUIREMENT \(v1\) ===\n# Requirement: old/);
  assert.match(text, /revise.*keep what was not criticised.*Assumptions/is);
  assert.match(text, /- no acceptance criteria/);
});
