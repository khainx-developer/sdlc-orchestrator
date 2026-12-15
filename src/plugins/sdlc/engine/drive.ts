import type { Engine } from "./engine.js";
import type { Action } from "./next-action.js";

export interface DriveTask {
  title: string;
  stage: string;
  needs_attention: boolean;
  branch: string | null;
  pr_number: number | null;
  parked: boolean;
}

export interface AutonomyPort {
  task(task_id: string): DriveTask;
  answerQuestions(task_id: string, stage: string): { parked: boolean };
  approve(task_id: string, stage: string): void;
  park(task_id: string, reason: string, question?: string, suggested?: string): void;
  markReady(task_id: string, summary: string): void;
}

export interface DriveResult {
  moved: boolean;
  needs_agent: boolean;
  hint: string | null;
  steps: string[];
}

const MAX_STEPS = 20;
const STOP = new Set(["dispatched", "waiting"]);

function readySummary(t: DriveTask): string {
  return `${t.title}: implemented on branch ${t.branch ?? "(none)"}${t.pr_number ? `, PR #${t.pr_number}` : ""}; the repo's tests passed. Written by the server from the task state: read the diff and the stage documents (get_stage_artifact) first; the edge cases logged for this task are in get_task_state.`;
}

export async function driveTask(engine: Engine, auto: AutonomyPort, task_id: string): Promise<DriveResult> {
  const steps: string[] = [];
  const hand = (hint: string): DriveResult => ({ moved: steps.length > 0, needs_agent: true, hint, steps });
  const stop = (): DriveResult => ({ moved: true, needs_agent: false, hint: null, steps });
  for (let i = 0; i < MAX_STEPS; i++) {
    const t = auto.task(task_id);
    if (t.parked) return steps.length ? stop() : hand("the task is parked");
    const a: Action = await engine.next(task_id);
    if (a.kind === "done") return steps.length ? stop() : hand(a.why);
    if (a.kind === "await_human_answer") {
      const r = auto.answerQuestions(task_id, a.stage);
      steps.push(`answered ${a.questions.length} open question(s) in the ${a.stage} from the document's own suggestions${r.parked ? "; parked" : ""}`);
      if (r.parked) return stop();
      continue;
    }
    if (a.kind === "await_human_approval") {
      try {
        auto.approve(task_id, a.stage);
        steps.push(`approved the ${a.stage} (policy.autonomy allows it)`);
      } catch (e: any) {
        auto.park(task_id, String(e?.message ?? e), `Approve this ${a.stage}?`, "approve");
        steps.push(`parked: ${String(e?.message ?? e)}`);
        return stop();
      }
      continue;
    }
    if (a.kind === "needs_judgment" && a.code === "request_approval") {
      auto.park(task_id, "the assessment rewrote the request and it needs the user's approval, which only they can give", "Approve, edit or reject the rewritten request?");
      steps.push("parked: the rewritten request needs the user's approval");
      return stop();
    }
    if (a.kind === "needs_judgment") {
      if (a.code === "ready_for_review" && t.stage === "review") {
        if (t.needs_attention) auto.park(task_id, "tests still failing after the retry limit; the task is in review flagged for attention", "Which tests fail, and is the plan wrong?");
        else auto.markReady(task_id, readySummary(t));
        steps.push(t.needs_attention ? "parked: tests still failing at the retry limit" : "marked ready for review");
        return stop();
      }
      return hand(a.why);
    }
    if (a.kind === "start_review") return hand("start_review was not requested");
    const r = await engine.step(task_id, { wait_seconds: 0 });
    steps.push(`${r.action.kind}: ${r.outcome}: ${r.detail}`.slice(0, 300));
    if (r.outcome === "blocked") return hand(r.detail);
    if (STOP.has(r.outcome)) return stop();
  }
  return steps.length ? stop() : hand("the engine made no progress");
}
