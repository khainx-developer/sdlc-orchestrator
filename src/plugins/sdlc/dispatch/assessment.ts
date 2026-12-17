import { redactForRepo } from "../../../config/redact.js";
import { promptAddendumOn } from "../../../config/config.js";
import { parseAssessmentResult, type AssessedRequest, type Assessment } from "../../../shared/assessment.js";
import { appendAssessmentRecord, assessmentInstructions, assessmentRecords, clipRaw, newAssessmentId, taskAssessment, type TaskAssessment } from "../stores/assessment-store.js";
import { ASSESSMENT_SKILL } from "../stores/assessment-store.js";
import { startAnalysisSession } from "./analysis-session.js";
import { getDispatch } from "./runner.js";

export interface AssessTarget {
  task_id: string;
  project_root: string;
  title: string;
  description?: string | null;
}

const RUNNING = new Set(["in-flight", "waiting_for_developer", "paused"]);

export function cleanRequest(root: string, r: AssessedRequest): AssessedRequest {
  const clean = (t: string) => redactForRepo(root, t)?.text ?? t;
  return { goal: clean(r.goal), acceptance_criteria: r.acceptance_criteria.map(clean), out_of_scope: r.out_of_scope.map(clean), open_questions: r.open_questions.map(clean) };
}

function record(a: AssessTarget, r: { dispatch_id: string | null; status: "assessed" | "unparsed" | "failed"; assessment?: Assessment; request?: AssessedRequest | null; prompt_addendum?: string | null; raw?: string; error?: string }): void {
  const clean = (t: string) => redactForRepo(a.project_root, t)?.text ?? t;
  appendAssessmentRecord({
    type: "result", at: new Date().toISOString(), task_id: a.task_id, assessment_id: newAssessmentId(), dispatch_id: r.dispatch_id, status: r.status,
    ...(r.status === "assessed" ? {} : { route: "full" as const }),
    ...(r.assessment ? { assessment: r.assessment } : {}),
    ...(r.prompt_addendum && promptAddendumOn(a.project_root) ? { prompt_addendum: clean(r.prompt_addendum) } : {}),
    ...(r.request ? { original: { title: clean(a.title), description: a.description == null ? null : clean(a.description) }, request: cleanRequest(a.project_root, r.request) } : {}), ...(r.raw !== undefined ? { raw: clipRaw(clean(r.raw)) } : {}), ...(r.error ? { error: clean(r.error) } : {}),
  });
}

async function start(a: AssessTarget): Promise<void> {
  try {
    const s = await startAnalysisSession({ task_id: a.task_id, project_root: a.project_root, skill: ASSESSMENT_SKILL, instructions: assessmentInstructions(a, promptAddendumOn(a.project_root)), assessment: true });
    appendAssessmentRecord({ type: "started", at: new Date().toISOString(), task_id: a.task_id, project_root: a.project_root, dispatch_id: s.dispatch_id });
  } catch (e: any) {
    record(a, { dispatch_id: null, status: "failed", error: String(e?.message ?? e) });
  }
}

function settle(a: AssessTarget, dispatch_id: string): void {
  let m;
  try { m = getDispatch(dispatch_id); } catch (e: any) { return record(a, { dispatch_id, status: "failed", error: String(e?.message ?? e) }); }
  if (RUNNING.has(m.status)) return;
  if (m.status === "failed" || m.read_only_violation?.length) return record(a, { dispatch_id, status: "failed", error: m.error ?? "the assessment changed files although read-only" });
  const text = m.artifact ?? "";
  const parsed = parseAssessmentResult(text);
  record(a, { dispatch_id, status: parsed ? "assessed" : "unparsed", assessment: parsed?.assessment, request: parsed?.request, prompt_addendum: parsed?.prompt_addendum, raw: text });
}

export async function ensureAssessment(a: AssessTarget): Promise<TaskAssessment> {
  let cur = taskAssessment(a.task_id);
  if (!cur.required) return cur;
  if (cur.status === "none" && !assessmentRecords(a.task_id).some((r) => r.type === "started")) {
    await start(a);
    cur = taskAssessment(a.task_id);
  }
  if (cur.status === "pending" && cur.dispatch_id) {
    settle(a, cur.dispatch_id);
    cur = taskAssessment(a.task_id);
  }
  return cur;
}
