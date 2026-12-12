import { test } from "node:test";
import assert from "node:assert/strict";
import { nextAction, taskKind, type Action, type Artifacts, type EnginePolicy, type TaskState } from "../plugins/sdlc/engine/next-action.js";
import { BUILDERS, type InstructionInput } from "../plugins/sdlc/engine/instructions.js";

const policy: EnginePolicy = { pipeline: ["requirement", "design", "plan"], after_pipeline: "implementation", max_attempts: 3 };
const clear = { state: "passed" as const, problems: [] as string[] };

function state(over: Partial<TaskState> = {}): TaskState {
  return {
    task_id: "task_1", stage: "requirement", terminal: false, parked_reason: null, autonomous: false, kind: "feature",
    dispatch_id: null, dispatch_status: null, last_dispatch: null, attempts: 0,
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
  { name: "a stage after plan is not driven yet", state: { stage: "implementation" }, artifacts: { requirement: doc(), design: doc(), plan: doc() }, expect: { kind: "needs_judgment" }, match: /outside the requirement, design and plan pipeline/ },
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
  for (const stage of stages) for (const autonomous of [false, true]) for (const approved of [false, true]) {
    const a = nextAction(state({ stage, autonomous, gates: { requirement: clear, test_levels: { state: "off", problems: [] }, approval: { required: true, approved } } }), policy, { requirement: doc(), design: doc(), plan: doc() });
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
