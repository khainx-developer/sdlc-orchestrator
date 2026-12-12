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
  | { kind: "dispatch"; stage: string; skill: string; inputs: InputRef[]; feedback: string[]; why: string }
  | { kind: "wait_dispatch"; dispatch_id: string | null }
  | { kind: "await_human_approval"; stage: string }
  | { kind: "await_human_answer"; stage: string; questions: OpenQuestionView[] }
  | { kind: "run_tests" }
  | { kind: "transition"; target: string; reason: string }
  | { kind: "needs_judgment"; why: string }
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

function dispatchAction(s: TaskState, p: EnginePolicy, a: Artifacts, feedback: string[], why: string): Action {
  if (s.attempts >= p.max_attempts)
    return judgment(`${s.attempts} dispatch attempt(s) for '${s.stage}' did not produce an accepted document (limit ${p.max_attempts}, from max_dispatch_retries)${s.last_dispatch?.error ? `; last error: ${s.last_dispatch.error}` : ""}${feedback.length ? `; still open: ${feedback.join("; ")}` : ""}. Ask the human whether to retry, revise by hand or cancel`);
  const entry = STAGE_TABLE[s.stage];
  const inputs = entry.inputs.filter((x) => a[x]).map((x) => ({ stage: x, version: a[x].version }));
  return { kind: "dispatch", stage: s.stage, skill: entry.skill, inputs, feedback, why };
}

export function nextAction(s: TaskState, p: EnginePolicy, a: Artifacts): Action {
  if (s.terminal) return { kind: "done", why: `the task is ${s.stage}` };
  if (s.parked_reason) return judgment(`the task is parked: ${s.parked_reason}`);
  if (!p.pipeline.includes(s.stage)) return judgment(`stage '${s.stage}' is outside the requirement, design and plan pipeline, which is all the engine drives so far; continue with the agent flow`);
  if (!STAGE_TABLE[s.stage]) return judgment(`the engine has no skill for stage '${s.stage}'`);
  if (s.kind === "investigation") return judgment("an investigation task has no pipeline: one read-only question is dispatched and answered by the agent");
  if (s.dispatch_status === "in-flight") return { kind: "wait_dispatch", dispatch_id: s.dispatch_id };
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
