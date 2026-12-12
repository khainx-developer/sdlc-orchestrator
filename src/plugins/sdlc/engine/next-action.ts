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

export interface WorkState {
  branch: string | null;
  branch_error: string | null;
  retry_count: number;
  max_test_retries: number;
  tests_first: boolean;
  test_command: boolean;
  coding: CodingOutcome | null;
  tests: TestOutcome | null;
  failed_tests_output: string | null;
  review_feedback: string | null;
}

export interface ReviewState {
  pending: { dispatch_id: string; running: boolean } | null;
  requested: boolean;
  done_block: string | null;
}

export interface TaskState {
  task_id: string;
  stage: string;
  terminal: boolean;
  parked_reason: string | null;
  autonomous: boolean;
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
    approval: { required: boolean; approved: boolean };
  };
}

export interface EnginePolicy {
  pipeline: string[];
  after_pipeline: string;
  max_attempts: number;
}

export type Artifacts = Record<string, { version: number; open_questions: OpenQuestionView[] }>;

export interface InputRef {
  stage: string;
  version: number;
}

export type Action =
  | { kind: "dispatch"; stage: string; mode: "analysis" | "coding"; skill: string | null; inputs: InputRef[]; feedback: string[]; why: string }
  | { kind: "wait_dispatch"; dispatch_id: string | null }
  | { kind: "await_human_approval"; stage: string }
  | { kind: "await_human_answer"; stage: string; questions: OpenQuestionView[] }
  | { kind: "run_tests" }
  | { kind: "start_review" }
  | { kind: "review_result"; dispatch_id: string }
  | { kind: "transition"; target: string; reason: string; needs_attention?: boolean }
  | { kind: "needs_judgment"; why: string; code?: "ready_for_review" }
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

function analysisFlow(s: TaskState, p: EnginePolicy, a: Artifacts): Action {
  if (!STAGE_TABLE[s.stage]) return judgment(`the engine has no skill for stage '${s.stage}'`);
  const last = s.last_dispatch;
  if (last?.read_only_violation.length)
    return judgment(`dispatch ${last.dispatch_id} changed files although it was read-only (${last.read_only_violation.slice(0, 5).join(", ")}); its output is untrusted and was not recorded. Look at what changed, then record a document yourself or cancel`);
  const doc = a[s.stage];
  if (!doc) return dispatchAction(s, p, a, [], s.attempts ? `retry after ${last?.status === "failed" ? "a failed dispatch" : "no document"}` : `no '${s.stage}' document yet`);
  if (doc.open_questions.length) return { kind: "await_human_answer", stage: s.stage, questions: doc.open_questions };
  if (s.stage === "requirement" && s.gates.requirement.state === "failed")
    return dispatchAction(s, p, a, s.gates.requirement.problems, "the requirement fails its quality gate");
  if (s.stage === "plan" && s.gates.test_levels.state === "failed")
    return dispatchAction(s, p, a, s.gates.test_levels.problems, "the plan fails the test levels gate");
  if (s.gates.approval.required && !s.gates.approval.approved) return { kind: "await_human_approval", stage: s.stage };
  const at = p.pipeline.indexOf(s.stage);
  const target = p.pipeline[at + 1] ?? p.after_pipeline;
  if (target === "verification") return judgment("the engine never moves a task into verification: the developer approves that stage");
  return { kind: "transition", target, reason: `${s.stage} document v${doc.version} accepted by the engine: no open questions, gates clear` };
}

function implementationFlow(s: TaskState, p: EnginePolicy, a: Artifacts): Action {
  const w = s.work;
  if (s.kind === "bug") return judgment("a bug task needs its reproduction test first (record_bug_reproduction); the engine does not drive bug fixes yet");
  if (s.kind === "refactor") return judgment("a refactor needs a baseline test run before the change; the engine does not drive refactors yet");
  if (w.tests_first) return judgment("tests_first is on for this repo: writing the failing tests first is the agent's step; the engine does not drive it yet");
  if (w.branch_error || !w.branch) return judgment(`the task has no valid branch (${w.branch_error ?? "none"}); fix the branch pattern in config.json`);
  const c = w.coding;
  if (c?.frozen_test_violation.length) return judgment(`the coding session edited a frozen test (${c.frozen_test_violation.slice(0, 3).join(", ")}); restore it or treat it as a wrong spec`);
  if (c?.spec_wrong) return judgment(`the coding session found the spec wrong: ${c.spec_issue ?? "(no detail)"}. Call report_spec_wrong`);
  if (c?.needs_clarification) return judgment(`the coding session needs an answer: ${c.question ?? "(no question given)"}`);
  const failure = [...(w.failed_tests_output ? [`the last test run failed:\n${w.failed_tests_output}`] : []), ...(w.review_feedback ? [w.review_feedback] : [])];
  if (!c) return dispatchCodingAction(s, p, a, failure, w.retry_count ? `fix after failed tests (retry ${w.retry_count})` : "no coding session yet");
  if (c.status === "failed" || c.success === false) return dispatchCodingAction(s, p, a, failure, `retry after a failed coding session${c.error ? `: ${c.error}` : ""}`);
  return { kind: "transition", target: "test", reason: `coding session ${c.dispatch_id} finished: ${c.summary ?? "done"}` };
}

function dispatchCodingAction(s: TaskState, p: EnginePolicy, a: Artifacts, feedback: string[], why: string): Action {
  const stop = tooManyAttempts(s, p, []);
  if (stop) return stop;
  const inputs = ["requirement", "plan"].filter((x) => a[x]).map((x) => ({ stage: x, version: a[x].version }));
  return { kind: "dispatch", stage: s.stage, mode: "coding", skill: null, inputs, feedback, why };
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
  const why = r.done_block ? `moving to done is blocked: ${r.done_block}` : "nothing blocks done; the human says when it is done (the engine never moves a task to done)";
  const code = r.done_block ? undefined : ("ready_for_review" as const);
  return { kind: "needs_judgment", ...(code ? { code } : {}), why: `review: ${why}. The independent AI review is optional and costs a session: offer it, and advance with start_review only when the human accepts` };
}

export function nextAction(s: TaskState, p: EnginePolicy, a: Artifacts): Action {
  if (s.terminal) return { kind: "done", why: `the task is ${s.stage}` };
  if (s.parked_reason) return judgment(`the task is parked: ${s.parked_reason}`);
  const inPipeline = p.pipeline.includes(s.stage);
  if (!inPipeline && !ENGINE_STAGES.includes(s.stage)) return judgment(`stage '${s.stage}' is outside the requirement, design, plan, implementation, test and review stages, which is all the engine drives so far; continue with the agent flow`);
  if (s.kind === "investigation") return judgment("an investigation task has no pipeline: one read-only question is dispatched and answered by the agent");
  if (s.dispatch_status === "in-flight") return { kind: "wait_dispatch", dispatch_id: s.dispatch_id };
  if (inPipeline) return analysisFlow(s, p, a);
  if (s.stage === "implementation") return implementationFlow(s, p, a);
  return s.stage === "test" ? testFlow(s) : reviewFlow(s);
}
