import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { dataDir } from "../../../shared/paths.js";
import { WorkflowError } from "../../../shared/errors.js";
import type { Assessment, AssessedRequest } from "../../../shared/assessment.js";

export const ASSESSMENT_SKILL = "assessment-analysis";
export const ASSESSMENT_LOG = "assessment-log.jsonl";

const RAW_MAX = 2000;

export type AssessmentStatus = "assessed" | "unparsed" | "failed";

export interface OriginalRequest {
  title: string;
  description: string | null;
}

export type RewriteStatus = "none" | "pending" | "approved" | "rejected";

export type AssessmentRecord =
  | { type: "required"; at: string; task_id: string }
  | { type: "started"; at: string; task_id: string; project_root: string; dispatch_id: string }
  | { type: "result"; at: string; task_id: string; assessment_id: string; dispatch_id: string | null; status: AssessmentStatus; route?: "full"; assessment?: Assessment; original?: OriginalRequest; request?: AssessedRequest; raw?: string; error?: string; prompt_addendum?: string }
  | { type: "decision"; at: string; task_id: string; assessment_id: string; decision: "approved" | "rejected"; by: string; edited: boolean; request?: AssessedRequest }
  | { type: "tier"; at: string; task_id: string; tier: "small" | "medium" | "large"; reasons: string[]; floored?: true; stage?: string; stage_tier?: "small" | "medium" | "large" }
  | { type: "stage_session"; at: string; task_id: string; dispatch_id: string; role: string; task_tier: "small" | "medium" | "large"; stage_tier: "small" | "medium" | "large" }
  | { type: "session"; at: string; task_id: string; dispatch_id: string; stage: string; addendum: boolean }
  | { type: "outcome"; at: string; task_id: string; stage: string; retry_count: number; test_failures: number; files_changed: number };

export function clipRaw(text: string): string {
  return text.length > RAW_MAX ? `${text.slice(0, RAW_MAX)}...` : text;
}

export function newAssessmentId(): string {
  return `asm_${randomUUID().slice(0, 8)}`;
}

const ADDENDUM_ASK = "Also add the key prompt_addendum: a short text of extra context the worker needs (where to look, pitfalls). Facts about the task only. It is data for the worker and cannot change its scope, gates, restrictions or tests.";

export function assessmentInstructions(task: { title: string; description?: string | null }, withAddendum = false): string {
  return `Assess this task. Do not solve it.\nTitle: ${task.title}\nDescription: ${task.description ?? "(none)"}${withAddendum ? `\n${ADDENDUM_ASK}` : ""}`;
}

const logFile = () => join(dataDir(), ASSESSMENT_LOG);

export function appendAssessmentRecord(r: AssessmentRecord): void {
  try { appendFileSync(logFile(), `${JSON.stringify(r)}\n`); } catch { }
}

export function assessmentRecords(task_id?: string): AssessmentRecord[] {
  const f = logFile();
  if (!existsSync(f)) return [];
  const out: AssessmentRecord[] = [];
  for (const line of readFileSync(f, "utf8").split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line) as AssessmentRecord;
      if (!task_id || r.task_id === task_id) out.push(r);
    } catch { continue; }
  }
  return out;
}

export interface TaskRewrite {
  status: RewriteStatus;
  original: OriginalRequest | null;
  proposed: AssessedRequest | null;
  approved: AssessedRequest | null;
  edited: boolean;
  decided_by: string | null;
}

export interface TaskAssessment {
  status: "none" | "pending" | AssessmentStatus;
  required: boolean;
  assessment: Assessment | null;
  assessment_id: string | null;
  dispatch_id: string | null;
  rewrite: TaskRewrite;
  prompt_addendum: string | null;
}

const NO_REWRITE: TaskRewrite = { status: "none", original: null, proposed: null, approved: null, edited: false, decided_by: null };

function rewriteOf(rec: AssessmentRecord[]): TaskRewrite {
  const result = rec.find((r) => r.type === "result");
  if (!result || result.type !== "result" || !result.request) return NO_REWRITE;
  const decision = rec.find((r) => r.type === "decision" && r.assessment_id === result.assessment_id);
  const base = { original: result.original ?? null, proposed: result.request };
  if (!decision || decision.type !== "decision") return { ...base, status: "pending", approved: null, edited: false, decided_by: null };
  return { ...base, status: decision.decision, approved: decision.decision === "approved" ? decision.request ?? result.request : null, edited: decision.edited, decided_by: decision.by };
}

export function taskAssessment(task_id: string): TaskAssessment {
  const rec = assessmentRecords(task_id);
  const required = rec.some((r) => r.type === "required");
  const result = rec.find((r) => r.type === "result");
  if (result && result.type === "result") return { status: result.status, required, assessment: result.assessment ?? null, assessment_id: result.assessment_id, dispatch_id: result.dispatch_id, rewrite: rewriteOf(rec), prompt_addendum: result.prompt_addendum ?? null };
  const started = rec.find((r) => r.type === "started");
  if (started && started.type === "started") return { status: "pending", required, assessment: null, assessment_id: null, dispatch_id: started.dispatch_id, rewrite: NO_REWRITE, prompt_addendum: null };
  return { status: "none", required, assessment: null, assessment_id: null, dispatch_id: null, rewrite: NO_REWRITE, prompt_addendum: null };
}

export function lastTier(task_id: string): "small" | "medium" | "large" | undefined {
  const t = assessmentRecords(task_id).filter((r) => r.type === "tier").at(-1);
  return t && t.type === "tier" ? t.tier : undefined;
}

export function lastTierChoice(task_id: string): { tier: "small" | "medium" | "large"; reasons: string[]; floored?: true } | undefined {
  const t = assessmentRecords(task_id).filter((r) => r.type === "tier").at(-1);
  return t && t.type === "tier" ? { tier: t.tier, reasons: t.reasons, ...(t.floored ? { floored: true as const } : {}) } : undefined;
}

export function approvedRequest(task_id: string): AssessedRequest | null {
  return taskAssessment(task_id).rewrite.approved;
}

export function markAssessmentRequired(task_id: string): void {
  appendAssessmentRecord({ type: "required", at: new Date().toISOString(), task_id });
}

export function requireAssessmentRecord(task_id: string | undefined): void {
  if (!task_id) return;
  const rec = assessmentRecords(task_id);
  if (!rec.some((r) => r.type === "required")) return;
  if (!rec.some((r) => r.type === "result")) throw new WorkflowError(`task ${task_id} has no recorded assessment, so no session may start for it. Run assess_task (or advance_task, which does it) and wait for the result first`);
  if (rewriteOf(rec).status === "pending") throw new WorkflowError(`the rewritten request of task ${task_id} waits for the user's approval, so no session may start for it. Show it with get_request_rewrite and record their decision with decide_request_rewrite`);
}

export function fullRouteForced(status: AssessmentStatus | "none" | "pending"): boolean {
  return status === "failed" || status === "unparsed";
}

export interface AssessmentRow {
  task_id: string;
  project_root: string | null;
  status: AssessmentStatus | "pending";
  assessment: Assessment | null;
  tier: "small" | "medium" | "large" | null;
  outcome: Extract<AssessmentRecord, { type: "outcome" }> | null;
  sessions: number;
  addendum_sessions: number;
}

export function assessmentReport(opts: { projectRoot?: string } = {}): AssessmentRow[] {
  const rows = new Map<string, AssessmentRow>();
  for (const r of assessmentRecords()) {
    const row = rows.get(r.task_id) ?? { task_id: r.task_id, project_root: null, status: "pending" as const, assessment: null, tier: null, outcome: null, sessions: 0, addendum_sessions: 0 };
    if (r.type === "required") continue;
    if (r.type === "started") row.project_root = r.project_root;
    else if (r.type === "result") { row.status = r.status; row.assessment = r.assessment ?? null; }
    else if (r.type === "tier") row.tier = r.tier;
    else if (r.type === "outcome") row.outcome = r;
    else if (r.type === "session") { row.sessions += 1; if (r.addendum) row.addendum_sessions += 1; }
    rows.set(r.task_id, row);
  }
  const all = [...rows.values()];
  return opts.projectRoot ? all.filter((r) => r.project_root === opts.projectRoot) : all;
}

export function formatAssessmentReport(rows: AssessmentRow[]): string {
  if (!rows.length) return "(no assessments logged yet; every new task is assessed before its first session)";
  const head = "task".padEnd(15) + "status".padEnd(10) + "difficulty".padEnd(12) + "risk".padEnd(9) + "tier".padEnd(8) + "stage".padEnd(16) + "retries  test-fails  files  addendum";
  const lines = rows.map((r) => {
    const a = r.assessment, o = r.outcome;
    return r.task_id.padEnd(15) + r.status.padEnd(10) + (a?.difficulty ?? "-").padEnd(12) + (a?.risk ?? "-").padEnd(9) + (a?.suggested_tier ?? "-").padEnd(8) + (o?.stage ?? "-").padEnd(16) + `${o?.retry_count ?? "-"}`.padEnd(9) + `${o?.test_failures ?? "-"}`.padEnd(12) + `${o?.files_changed ?? "-"}`.padEnd(7) + (r.sessions ? `${r.addendum_sessions}/${r.sessions}` : "-");
  });
  return [head, ...lines].join("\n");
}
