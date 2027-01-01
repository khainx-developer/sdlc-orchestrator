import { requireFeature } from "./features.js";
import { ciRequiredChecks } from "../../../config/config.js";
import { evaluateChecks, ciFailureInstructions, redactCi, type CiCheckInput, type CiState } from "./ci-gate.js";
import { parseVerdict } from "../stores/review-outcomes.js";
import { readDispatchMeta } from "../stores/dispatch-store.js";
import { gradeFindings, gradeText, isMinorOnly, isSerious } from "./review-findings.js";
import { WorkflowError } from "../../../shared/errors.js";
import type { Workflow } from "./service.js";
import { now } from "../../../shared/values.js";

export function extractFindings(markdown: string): string {
  const lines = markdown.split(/\r?\n/);
  const start = lines.findIndex((l) => /^#{1,6}\s*Findings\b/i.test(l));
  if (start < 0) return markdown.trim();
  const level = /^#+/.exec(lines[start])![0].length;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) { const m = /^(#{1,6})\s/.exec(lines[i]); if (m && m[1].length <= level) { end = i; break; } }
  return lines.slice(start + 1, end).join("\n").trim() || markdown.trim();
}

export class Cycles {
  constructor(private wf: Workflow) {}

  handleReviewResult(task_id: string, review_dispatch_id: string) {
    const t = this.wf.shape(this.wf.row(task_id));
    const pol = this.wf.policy();
    if (t.stage !== "review") throw new WorkflowError(`handle_review_result applies to a task in 'review'; task is in '${t.stage}'`);
    if (t.dispatch_status === "in-flight") throw new WorkflowError(`dispatch ${t.dispatch_id} is still in-flight`);
    if (this.wf.db.prepare("SELECT 1 FROM review_cycles WHERE task_id=? AND review_dispatch_id=?").get(task_id, review_dispatch_id))
      throw new WorkflowError(`review ${review_dispatch_id} was already handled for this task`);
    const m = readDispatchMeta(review_dispatch_id);
    if (m.task_id !== task_id) throw new WorkflowError(`dispatch ${review_dispatch_id} belongs to task ${m.task_id}, not ${task_id}`);
    if (m.kind !== "analysis") throw new WorkflowError(`dispatch ${review_dispatch_id} is a ${m.kind} dispatch, not a review`);
    if (m.status !== "completed") return { action: "review_failed" as const, task: this.wf.getTask(task_id), message: `review ${review_dispatch_id} is ${m.status}${m.error ? `: ${m.error}` : ""}; no verdict to act on. Start the review again or ask the human.` };
    const doc = m.artifact ?? m.output;
    const verdict = parseVerdict(doc);
    if (!verdict) return { action: "no_verdict" as const, task: this.wf.getTask(task_id), message: `review ${review_dispatch_id} printed no Verdict; show it to the human instead of retrying.` };
    const findings = extractFindings(doc ?? "");
    const record = (action: string) =>
      this.wf.db.prepare("INSERT INTO review_cycles (task_id,review_dispatch_id,verdict,findings,action,created_at) VALUES (?,?,?,?,?,?)").run(task_id, review_dispatch_id, verdict, findings, action, now());
    const grades = gradeFindings(findings);
    if (verdict === "approve") {
      record("clean");
      const note = isSerious(grades) ? ` The verdict says approve but the findings list ${gradeText(grades)}: read them before you offer done.` : "";
      const unchecked = this.wf.decisions.uncheckedIn(t.project_root, doc ?? "");
      const gap = unchecked.length ? ` The review does not mention project decision(s) ${unchecked.join(", ")}: say so, they were not checked.` : "";
      return { action: "clean" as const, task: this.wf.getTask(task_id), grades, message: `The review approved the change.${note}${gap} Show it to the human; they say when it is done.` };
    }
    const hotfix = t.kind === "bug" && !!this.wf.bugs.view(task_id)?.hotfix;
    if (isMinorOnly(grades) && !hotfix) {
      record("clean");
      return { action: "clean" as const, task: this.wf.getTask(task_id), grades, message: `The review asked for changes, but every finding is minor (${gradeText(grades)}), so the task is not sent back. Show the findings to the human; they decide whether to fix them before done.` };
    }
    const used = (this.wf.db.prepare("SELECT COUNT(*) AS n FROM review_cycles WHERE task_id=? AND action='retry_coding'").get(task_id) as any).n as number;
    if (used < pol.review_retry_limit) {
      record("retry_coding");
      const history = this.reviewHistory(task_id);
      const instructions = [
        `An independent code review of your change on this branch asked for changes (automatic fix ${used + 1} of ${pol.review_retry_limit}). Fix every finding below, keep to the plan's scope, and do not weaken or delete tests to make them pass.`,
        "", "REVIEW FINDINGS TO FIX:", findings,
        ...(history.length > 1 ? ["", "EARLIER REVIEW FINDINGS (already sent back once; make sure they stay fixed):", ...history.slice(0, -1).map((h) => `Review ${h.cycle}:\n${h.findings}`)] : []),
      ].join("\n");
      this.wf.transition(task_id, "implementation", `review_retry ${used + 1}/${pol.review_retry_limit}: changes-requested by ${review_dispatch_id}`, false, true);
      return { action: "retry_coding" as const, task: this.wf.getTask(task_id), retries_used: used + 1, retry_limit: pol.review_retry_limit, grades, coding_instructions: instructions,
        message: `Changes requested: task sent back to implementation (automatic fix ${used + 1} of ${pol.review_retry_limit}). Continue with advance_task, which hands the findings to the coding session; offer another review once the tests pass.` };
    }
    record("parked");
    const history = this.reviewHistory(task_id);
    const summary = `review_retry_limit (${pol.review_retry_limit}) reached: ${history.length} AI review(s) all asked for changes`;
    const full = history.map((h) => `Review ${h.cycle} (${h.review_dispatch_id}, ${h.verdict}, ${h.created_at}):\n${h.findings}`).join("\n\n");
    if (t.autonomous) this.wf.autonomy.park(task_id, summary, "The review keeps finding problems. Fix by hand, change the plan, or accept as is?", undefined);
    else this.wf.db.prepare("UPDATE tasks SET needs_attention=1, updated_at=? WHERE task_id=?").run(now(), task_id);
    return { action: "parked" as const, task: this.wf.getTask(task_id), retries_used: used, retry_limit: pol.review_retry_limit, review_history: history,
      message: `${summary}. The task stays in review for a human.\n\n${full}` };
  }

  reviewHistory(task_id: string) {
    const rows = this.wf.db.prepare("SELECT review_dispatch_id, verdict, findings, action, created_at FROM review_cycles WHERE task_id=? ORDER BY id").all(task_id) as any[];
    return rows.map((r, i) => ({ cycle: i + 1, ...r })) as { cycle: number; review_dispatch_id: string; verdict: string; findings: string; action: string; created_at: string }[];
  }

  handleCiResult(task_id: string, a: { pr_number: number; head_sha?: string; checks: CiCheckInput[] }) {
    const t = this.wf.shape(this.wf.row(task_id));
    requireFeature(t.project_root, "ci_gate");
    const pol = this.wf.policy();
    if (t.stage !== "review") throw new WorkflowError(`handle_ci_result applies to a task in 'review'; task is in '${t.stage}'`);
    if (t.dispatch_status === "in-flight") throw new WorkflowError(`dispatch ${t.dispatch_id} is still in-flight`);
    const ev = evaluateChecks(a.checks, ciRequiredChecks(t.project_root));
    const names = (v: string) => ev.counted.filter((c) => c.verdict === v).map((c) => redactCi(t.project_root, c.name));
    const summary = { counted: ev.counted.length, ignored: ev.ignored.map((c) => redactCi(t.project_root, c.name)), failing: names("fail"), pending: names("pending").concat(names("unknown")) };
    const record = (action: string) =>
      this.wf.db.prepare("INSERT INTO ci_cycles (task_id,pr_number,head_sha,state,failing,action,created_at) VALUES (?,?,?,?,?,?,?)")
        .run(task_id, a.pr_number, a.head_sha ?? null, ev.state, JSON.stringify(summary.failing), action, now());
    const base = { task: this.wf.getTask(task_id), ci_state: ev.state as CiState, ...summary };
    if (ev.state === "pending")
      return { action: "pending" as const, ...base, message: `CI is still running (${summary.pending.join(", ")}${ev.unknown_states.length ? `; unrecognised state(s): ${ev.unknown_states.join(", ")}, treated as pending` : ""}). Nothing is stored. Check again when the human asks or the session resumes; do not poll in a loop.` };
    if (ev.state === "no_checks" || ev.state === "no_required_checks") {
      record("not_passed");
      return { action: "not_passed" as const, ...base, message: ev.state === "no_checks"
        ? "The PR has no checks at all. That is not a pass. Tell the human; they can add CI to the repo, or waive the gate on their say-so (waive_gate, gate ci)."
        : `The PR has checks, but none is required on the base branch and none is listed in ci_required_checks. That is not a pass. Ask the human to list the checks that count: sdlc-orchestrator config set ci_required_checks "<name>,<name>" --repo <path>. Checks seen (not counted): ${summary.ignored.join(", ") || "none"}.` };
    }
    if (ev.state === "passed") {
      record("passed");
      return { action: "passed" as const, ...base, message: "All required checks passed. Show the human the result; the task may now be marked done. The human merges the PR: never merge or push." };
    }
    const used = (this.wf.db.prepare("SELECT COUNT(*) AS n FROM ci_cycles WHERE task_id=? AND action='retry_coding'").get(task_id) as any).n as number;
    if (used < pol.ci_retry_limit) {
      const instructions = ciFailureInstructions(t.project_root, ev, used, pol.ci_retry_limit, a.pr_number);
      this.wf.transition(task_id, "implementation", `ci_retry ${used + 1}/${pol.ci_retry_limit}: required check(s) failed: ${summary.failing.join(", ")}`, false, true);
      record("retry_coding");
      return { action: "retry_coding" as const, ...base, task: this.wf.getTask(task_id), retries_used: used + 1, retry_limit: pol.ci_retry_limit, coding_instructions: instructions,
        message: `Required CI check(s) failed: task sent back to implementation (automatic fix ${used + 1} of ${pol.ci_retry_limit}). Start dispatch_coding_task with coding_instructions, push, run_tests, then review and read the checks again.` };
    }
    record("parked");
    const why = `ci_retry_limit (${pol.ci_retry_limit}) reached: required check(s) still failing: ${summary.failing.join(", ")}`;
    if (t.autonomous) this.wf.autonomy.park(task_id, why, "CI keeps failing on this PR. Fix by hand, change the plan, or waive the gate?", undefined);
    else this.wf.db.prepare("UPDATE tasks SET needs_attention=1, updated_at=? WHERE task_id=?").run(now(), task_id);
    return { action: "parked" as const, ...base, task: this.wf.getTask(task_id), retries_used: used, retry_limit: pol.ci_retry_limit, ci_history: this.ciHistory(task_id), message: `${why}. The task stays in review for a human. A flaky or environment failure may be re-run in CI; then call handle_ci_result again.` };
  }

  waiveCiGate(task_id: string, reason: string) {
    const t = this.wf.shape(this.wf.row(task_id));
    requireFeature(t.project_root, "ci_gate");
    if (t.stage !== "review") throw new WorkflowError(`waive_gate with gate "ci" applies to a task in 'review'; task is in '${t.stage}'`);
    if (t.autonomous) throw new WorkflowError("an autonomous run never waives the CI gate: park the task for the human instead");
    if (reason.trim().length < 3) throw new WorkflowError("reason is empty: say why the gate is waived");
    this.wf.db.prepare("INSERT INTO ci_cycles (task_id,pr_number,head_sha,state,failing,action,created_at) VALUES (?,?,?,?,?,?,?)")
      .run(task_id, Number(t.linked_refs.pr_number) || 0, null, "waived", JSON.stringify([redactCi(t.project_root, reason.trim())]), "waived", now());
    return { action: "waived" as const, task: this.wf.getTask(task_id), message: "CI gate waived for this review; the task may be marked done. This is logged with your reason." };
  }

  ciHistory(task_id: string) {
    const rows = this.wf.db.prepare("SELECT pr_number, head_sha, state, failing, action, created_at FROM ci_cycles WHERE task_id=? ORDER BY id").all(task_id) as any[];
    return rows.map((r, i) => ({ cycle: i + 1, ...r, failing: JSON.parse(r.failing) as string[] }));
  }

  ciStatus(task_id: string): { gate: "none" | "passed" | "waived" | CiState | "parked" | "retry_coding"; cycles: number } {
    const t = this.wf.row(task_id);
    const rows = this.ciHistory(task_id);
    const last = [...rows].reverse().find((r) => r.created_at >= t.stage_entered_at);
    if (!last) return { gate: "none", cycles: rows.length };
    const gate = last.action === "waived" ? "waived" : last.action === "passed" ? "passed" : last.action === "not_passed" ? last.state : last.action;
    return { gate: gate as any, cycles: rows.length };
  }
}
