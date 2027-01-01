export interface OpenQuestionView {
  id: string;
  question: string;
}

export interface GateView {
  state: "off" | "no_document" | "passed" | "waived" | "failed";
  problems: string[];
}

export interface LastDispatch {
  dispatch_id: string;
  status: "in-flight" | "waiting_for_developer" | "paused" | "completed" | "failed";
  error: string | null;
  read_only_violation: string[];
}

export interface CodingOutcome {
  dispatch_id: string;
  status: LastDispatch["status"];
  success: boolean | null;
  error: string | null;
  summary: string | null;
  spec_wrong: boolean;
  spec_issue: string | null;
  needs_clarification: boolean;
  question: string | null;
  frozen_test_violation: string[];
}

export interface TestOutcome {
  dispatch_id: string;
  status: LastDispatch["status"];
  passed: boolean | null;
  error: string | null;
}

export interface AuthoringOutcome {
  dispatch_id: string;
  status: LastDispatch["status"];
  frozen_files: number;
  scope_violation: string[];
  error: string | null;
}

export interface RedOutcome {
  dispatch_id: string;
  status: LastDispatch["status"];
  verdict: "red" | "vacuous" | "broken" | null;
  error: string | null;
}

export interface BugState {
  reproduction: "missing" | "recorded" | "waived";
  repro_dispatch_id: string | null;
  hotfix: boolean;
  fix_scope: string[];
}

export interface WorkState {
  branch: string | null;
  branch_error: string | null;
  retry_count: number;
  max_test_retries: number;
  tests_first: boolean;
  test_command: boolean;
  coding: CodingOutcome | null;
  tests: TestOutcome | null;
  authoring: AuthoringOutcome | null;
  red: RedOutcome | null;
  baseline: TestOutcome | null;
  bug: BugState | null;
  coded_before: boolean;
  failed_tests_output: string | null;
  review_feedback: string | null;
}

export interface ReviewState {
  pending: { dispatch_id: string; running: boolean } | null;
  requested: boolean;
  done_block: string | null;
  lessons_due?: boolean;
}

export interface TaskState {
  task_id: string;
  stage: string;
  terminal: boolean;
  parked_reason: string | null;
  autonomous: boolean;
  rewrite_pending?: boolean;
  kind: TaskKind;
  dispatch_id: string | null;
  dispatch_status: "in-flight" | "completed" | "failed" | null;
  last_dispatch: LastDispatch | null;
  attempts: number;
  work: WorkState;
  review: ReviewState;
  gates: {
    requirement: GateView;
    test_levels: GateView;
    decisions?: GateView;
    approval: { required: boolean; approved: boolean };
  };
}

export interface EnginePolicy {
  pipeline: string[];
  after_pipeline: string;
  max_attempts: number;
  ends?: "coding" | "answer";
}

export type Artifacts = Record<string, { version: number; open_questions: OpenQuestionView[] }>;

export interface InputRef {
  stage: string;
  version: number;
}

export type Action =
  | { kind: "dispatch"; stage: string; mode: "analysis" | "coding" | "authoring"; skill: string | null; inputs: InputRef[]; feedback: string[]; why: string; frozen_from?: string }
  | { kind: "wait_dispatch"; dispatch_id: string | null }
  | { kind: "await_human_approval"; stage: string }
  | { kind: "await_human_answer"; stage: string; questions: OpenQuestionView[] }
  | { kind: "run_tests"; expect_fail?: boolean; why?: string }
  | { kind: "record_reproduction"; test_dispatch_id: string; run_dispatch_id: string }
  | { kind: "start_review" }
  | { kind: "review_result"; dispatch_id: string }
  | { kind: "transition"; target: string; reason: string; needs_attention?: boolean }
  | { kind: "needs_judgment"; why: string; code?: "ready_for_review" | "request_approval" }
  | { kind: "done"; why: string };

export type TaskKind = "feature" | "bug" | "refactor" | "investigation";

export interface StageEntry {
  skill: string;
  inputs: string[];
}

export const STAGE_TABLE: Record<string, StageEntry> = {
  requirement: { skill: "requirement-analysis", inputs: [] },
  design: { skill: "design-analysis", inputs: ["requirement"] },
  plan: { skill: "plan-creation", inputs: ["requirement", "design"] },
};

export const ENGINE_SOURCE = "advance";
export const BUG_STAGE = "bug-analysis";
export const BUG_SKILL = "bug-reproduction";
export const LESSONS_STAGE = "lessons";
export const LESSONS_SKILL = "lesson-mining";

export function taskKind(kind: string, description: string | null): TaskKind {
  if (kind === "bug") return "bug";
  const marker = /^\s*Kind:\s*(feature|bug|refactor|investigation)\b/i.exec(description ?? "")?.[1]?.toLowerCase();
  return (marker as TaskKind | undefined) ?? "feature";
}

const judgment = (why: string): Action => ({ kind: "needs_judgment", why });

const ENGINE_STAGES = ["implementation", "test", "review"];

function tooManyAttempts(s: TaskState, p: EnginePolicy, feedback: string[]): Action | null {
  if (s.attempts < p.max_attempts) return null;
  return judgment(`${s.attempts} dispatch attempt(s) for '${s.stage}' did not produce an accepted result (limit ${p.max_attempts}, from max_dispatch_retries)${s.last_dispatch?.error ? `; last error: ${s.last_dispatch.error}` : ""}${feedback.length ? `; still open: ${feedback.join("; ")}` : ""}. Ask the human whether to retry, revise by hand or cancel`);
}

function dispatchAction(s: TaskState, p: EnginePolicy, a: Artifacts, feedback: string[], why: string): Action {
  const stop = tooManyAttempts(s, p, feedback);
  if (stop) return stop;
  const entry = STAGE_TABLE[s.stage];
  const inputs = entry.inputs.filter((x) => a[x]).map((x) => ({ stage: x, version: a[x].version }));
  return { kind: "dispatch", stage: s.stage, mode: "analysis", skill: entry.skill, inputs, feedback, why };
}

function failedGates(s: TaskState): { problems: string[]; why: string } | null {
  const failed: { problems: string[]; why: string }[] = [];
  if (s.stage === "requirement" && s.gates.requirement.state === "failed") failed.push({ problems: s.gates.requirement.problems, why: "the requirement fails its quality gate" });
  if (s.stage === "plan" && s.gates.test_levels.state === "failed") failed.push({ problems: s.gates.test_levels.problems, why: "the plan fails the test levels gate" });
  if (s.gates.decisions?.state === "failed") failed.push({ problems: s.gates.decisions.problems, why: `the ${s.stage} does not account for every project decision` });
  return failed.length ? { problems: failed.flatMap((f) => f.problems), why: failed.map((f) => f.why).join("; ") } : null;
}

function analysisFlow(s: TaskState, p: EnginePolicy, a: Artifacts): Action {
  if (!STAGE_TABLE[s.stage]) return judgment(`the engine has no skill for stage '${s.stage}'`);
  const last = s.last_dispatch;
  if (last?.read_only_violation.length)
    return judgment(`dispatch ${last.dispatch_id} changed files although it was read-only (${last.read_only_violation.slice(0, 5).join(", ")}); its output is untrusted and was not recorded. Look at what changed, then record a document yourself or cancel`);
  const doc = a[s.stage];
  if (!doc) return dispatchAction(s, p, a, [], s.attempts ? `retry after ${last?.status === "failed" ? "a failed dispatch" : "no document"}` : `no '${s.stage}' document yet`);
  if (doc.open_questions.length) return { kind: "await_human_answer", stage: s.stage, questions: doc.open_questions };
  const failed = failedGates(s);
  if (failed) return dispatchAction(s, p, a, failed.problems, failed.why);
  if (s.gates.approval.required && !s.gates.approval.approved) return { kind: "await_human_approval", stage: s.stage };
  const at = p.pipeline.indexOf(s.stage);
  if (p.ends === "answer" && at === p.pipeline.length - 1) return judgment(`the answer is ready (${s.stage} document v${doc.version}): show it to the human, then close the task with a transition to done. This route is analysis only and writes no code`);
  const target = p.pipeline[at + 1] ?? p.after_pipeline;
  if (target === "verification") return judgment("the engine never moves a task into verification: the developer approves that stage");
  return { kind: "transition", target, reason: `${s.stage} document v${doc.version} accepted by the engine: no open questions, gates clear` };
}

function implementationFlow(s: TaskState, p: EnginePolicy, a: Artifacts): Action {
  const w = s.work;
  if (w.branch_error || !w.branch) return judgment(`the task has no valid branch (${w.branch_error ?? "none"}); fix the branch pattern in config.json`);
  if (s.kind === "refactor" && !w.coded_before) {
    const stop = baselineStep(w);
    if (stop) return stop;
  }
  let frozenFrom: string | undefined;
  if (s.kind === "bug") {
    const step = bugStep(s, p, a);
    if (step.action) return step.action;
    frozenFrom = step.frozen_from;
  } else if (w.tests_first && s.kind === "feature") {
    const first = testsFirstStep(s, p, a);
    if (first.action) return first.action;
    frozenFrom = first.frozen_from;
  }
  const c = w.coding;
  if (c?.frozen_test_violation.length) return judgment(`the coding session edited a frozen test (${c.frozen_test_violation.slice(0, 3).join(", ")}); restore it or treat it as a wrong spec`);
  if (c?.spec_wrong) return judgment(`the coding session found the spec wrong: ${c.spec_issue ?? "(no detail)"}. Call report_spec_wrong`);
  if (c?.needs_clarification) return judgment(`the coding session needs an answer: ${c.question ?? "(no question given)"}`);
  const failure = [...(w.failed_tests_output ? [`the last test run failed:\n${w.failed_tests_output}`] : []), ...(w.review_feedback ? [w.review_feedback] : [])];
  if (!c) return dispatchCodingAction(s, p, a, failure, w.retry_count ? `fix after failed tests (retry ${w.retry_count})` : "no coding session yet", frozenFrom);
  if (c.status === "failed" || c.success === false) return dispatchCodingAction(s, p, a, failure, `retry after a failed coding session${c.error ? `: ${c.error}` : ""}`, frozenFrom);
  return { kind: "transition", target: "test", reason: `coding session ${c.dispatch_id} finished: ${c.summary ?? "done"}` };
}

function baselineStep(w: WorkState): Action | null {
  if (!w.test_command) return judgment("no test command is detected or set for this repo, so the refactor has no baseline; set projects.<root>.test_command in config.json");
  const b = w.baseline;
  if (!b) return { kind: "run_tests", why: "baseline run before the refactor" };
  if (b.error) return judgment(`the baseline test run could not complete: ${b.error}`);
  if (!b.passed) return judgment(`the baseline is already red (${b.dispatch_id}): this is not a safe refactor. Tell the human; the engine will not start the change`);
  return null;
}

function bugStep(s: TaskState, p: EnginePolicy, a: Artifacts): { action: Action | null; frozen_from?: string } {
  const w = s.work;
  const bug = w.bug;
  if (!bug) return { action: judgment("the task is a bug but the server has no bug record for it") };
  const last = s.last_dispatch;
  if (last?.read_only_violation.length)
    return { action: judgment(`dispatch ${last.dispatch_id} changed files although it was read-only (${last.read_only_violation.slice(0, 5).join(", ")}); its output is untrusted and was not recorded. Look at what changed, then record the analysis yourself or cancel`) };
  const doc = a[BUG_STAGE];
  if (!doc) {
    const stop = tooManyAttempts(s, p, []);
    if (stop) return { action: stop };
    const inputs = a.requirement ? [{ stage: "requirement", version: a.requirement.version }] : [];
    return { action: { kind: "dispatch", stage: BUG_STAGE, mode: "analysis", skill: BUG_SKILL, inputs, feedback: [], why: s.attempts ? "retry the bug analysis" : "a bug is proved before it is fixed: find the cause and specify the failing test" } };
  }
  if (!bug.fix_scope.length) return { action: judgment("the bug analysis names no Fix Scope (the cause may not be found): read it, then revise it or ask the human") };
  if (bug.reproduction === "recorded") return { action: null, frozen_from: bug.repro_dispatch_id ?? undefined };
  if (bug.reproduction === "waived") return { action: null };
  const first = testsFirstStep(s, p, a);
  if (first.action) return first;
  if (!w.red) return { action: judgment("the reproduction run is missing") };
  return { action: { kind: "record_reproduction", test_dispatch_id: first.frozen_from!, run_dispatch_id: w.red.dispatch_id } };
}

function testsFirstStep(s: TaskState, p: EnginePolicy, a: Artifacts): { action: Action | null; frozen_from?: string } {
  const w = s.work;
  const u = w.authoring;
  if (!w.test_command) return { action: judgment("the failing tests must be run, but no test command is detected or set for this repo; set projects.<root>.test_command in config.json") };
  if (!u || u.status === "failed" || (u.status === "completed" && !u.frozen_files)) {
    const stop = tooManyAttempts(s, p, []);
    if (stop) return { action: stop };
    const inputs = ["requirement", "plan", BUG_STAGE].filter((x) => a[x]).map((x) => ({ stage: x, version: a[x].version }));
    return { action: { kind: "dispatch", stage: s.stage, mode: "authoring", skill: null, inputs, feedback: [], why: u ? `retry the test-writing step${u.error ? `: ${u.error}` : ""}` : s.kind === "bug" ? "the reproduction test is written before the fix" : "tests_first is on: the failing tests are written before the code" } };
  }
  if (u.scope_violation.length) return { action: judgment(`the test-writing session changed files outside the test paths (${u.scope_violation.slice(0, 5).join(", ")}): stubs or stray edits. Show them to the human, then decide`) };
  const r = w.red;
  if (!r) return { action: { kind: "run_tests", expect_fail: true, why: "the new tests must fail before the code exists" } };
  if (r.verdict === "vacuous") return { action: judgment(`the new tests already pass (${r.dispatch_id}), so they check nothing new${s.kind === "bug" ? " and do not show the bug" : ""}. Offer a retry of the test-writing step${s.kind === "bug" ? "; only the human can say a bug cannot be reproduced (record_cannot_reproduce)" : ""}`) };
  if (r.verdict === "broken" || !r.verdict) return { action: judgment(`the new tests could not run (${r.dispatch_id})${r.error ? `: ${r.error}` : ""}: an import, compile or setup error. Show the output tail to the human and offer a retry of the test-writing step`) };
  return { action: null, frozen_from: u.dispatch_id };
}

function dispatchCodingAction(s: TaskState, p: EnginePolicy, a: Artifacts, feedback: string[], why: string, frozenFrom?: string): Action {
  const stop = tooManyAttempts(s, p, []);
  if (stop) return stop;
  const inputs = ["requirement", "plan"].filter((x) => a[x]).map((x) => ({ stage: x, version: a[x].version }));
  return { kind: "dispatch", stage: s.stage, mode: "coding", skill: null, inputs, feedback, why, ...(frozenFrom ? { frozen_from: frozenFrom } : {}) };
}

function testFlow(s: TaskState): Action {
  const w = s.work;
  if (!w.test_command) return judgment("no test command is detected or set for this repo; set projects.<root>.test_command in config.json");
  const t = w.tests;
  if (!t) return { kind: "run_tests" };
  if (t.error) return judgment(`the test run could not complete: ${t.error}`);
  if (t.passed) return { kind: "transition", target: "review", reason: `tests passed (${t.dispatch_id})` };
  if (w.retry_count >= w.max_test_retries)
    return { kind: "transition", target: "review", needs_attention: true, reason: `max_test_retries (${w.max_test_retries}) reached; tests still failing (${t.dispatch_id})` };
  return { kind: "transition", target: "implementation", reason: `tests failed (${t.dispatch_id}); retry ${w.retry_count + 1} of ${w.max_test_retries}` };
}

function reviewFlow(s: TaskState): Action {
  const r = s.review;
  if (r.pending) return r.pending.running ? { kind: "wait_dispatch", dispatch_id: r.pending.dispatch_id } : { kind: "review_result", dispatch_id: r.pending.dispatch_id };
  if (r.requested && !s.autonomous) return { kind: "start_review" };
  if (r.lessons_due)
    return { kind: "dispatch", stage: LESSONS_STAGE, mode: "analysis", skill: LESSONS_SKILL, inputs: [], feedback: [], why: "the work on this task was corrected along the way: find the rule that would have prevented it" };
  const why = r.done_block ? `moving to done is blocked: ${r.done_block}` : "nothing blocks done; the human says when it is done (the engine never moves a task to done)";
  const code = r.done_block ? undefined : ("ready_for_review" as const);
  return { kind: "needs_judgment", ...(code ? { code } : {}), why: `review: ${why}. The independent AI review is optional and costs a session: offer it, and advance with start_review only when the human accepts` };
}

export function nextAction(s: TaskState, p: EnginePolicy, a: Artifacts): Action {
  if (s.terminal) return { kind: "done", why: `the task is ${s.stage}` };
  if (s.parked_reason) return judgment(`the task is parked: ${s.parked_reason}`);
  if (s.rewrite_pending) return { kind: "needs_judgment", code: "request_approval", why: "the assessment rewrote the request and the user has not approved it yet: show it with get_request_rewrite (original and rewrite side by side), ask them to approve, edit or reject it, and record that with decide_request_rewrite. The server starts no session until they decide" };
  const inPipeline = p.pipeline.includes(s.stage);
  if (!inPipeline && !ENGINE_STAGES.includes(s.stage)) return judgment(`stage '${s.stage}' is outside the requirement, design, plan, implementation, test and review stages, which is all the engine drives so far; continue with the agent flow`);
  if (s.kind === "investigation" && p.ends !== "answer") return judgment("an investigation task has no pipeline: one read-only question is dispatched and answered by the agent");
  if (s.dispatch_status === "in-flight") return { kind: "wait_dispatch", dispatch_id: s.dispatch_id };
  if (inPipeline) return analysisFlow(s, p, a);
  if (s.stage === "implementation") return implementationFlow(s, p, a);
  return s.stage === "test" ? testFlow(s) : reviewFlow(s);
}
