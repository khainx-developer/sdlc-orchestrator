import { featureState } from "../../../config/config.js";
import type { Policy } from "./policy.js";
import { routeFor, type TriageRules } from "./triage.js";
import type { Flags, TaskShape, Workflow } from "./service.js";

export const isHeavy = (f: Flags, rules?: TriageRules) => routeFor(f, rules).heavy;
export const isRisky = (f: Flags) => f.breaking || !f.reversible;

export class Gates {
  constructor(private wf: Workflow) {}

  requiredGate(t: TaskShape, stage: string, pol: Policy) {
    const g = pol.requires_human_approval.find((x) => x.stage === stage);
    if (!g) return null;
    if (g.when === "risky" && !isRisky(t.flags)) return null;
    return g;
  }
  isApproved(task_id: string, stage: string) {
    const a = this.wf.db
      .prepare("SELECT created_at FROM approvals WHERE task_id=? AND stage=? ORDER BY id DESC LIMIT 1")
      .get(task_id, stage) as any;
    if (!a) return false;
    const art = this.wf.db.prepare("SELECT MAX(created_at) AS c FROM stage_artifacts WHERE task_id=? AND stage=?").get(task_id, stage) as any;
    return !art?.c || a.created_at >= art.c; // a revised artifact invalidates an older approval
  }

  validTransitions(task_id: string) {
    const t = this.wf.shape(this.wf.row(task_id));
    const pol = this.wf.policy();
    return (pol.transitions[t.stage] ?? []).map((to) => {
      const blocked = this.blockReason(t, to, pol);
      return blocked ? { stage: to, allowed: false, blocked_by: blocked } : { stage: to, allowed: true };
    });
  }

  blockReason(t: TaskShape, to: string, pol: Policy): string | null {
    if (!(pol.transitions[t.stage] ?? []).includes(to)) return `policy does not allow ${t.stage} -> ${to}`;
    if (to === "verification" && t.autonomous) return "verify is not available in autopilot: an autonomous task never enters the verification stage";
    const idx = (s: string) => pol.stages.indexOf(s);
    const forward = idx(to) > idx(t.stage);
    if (forward && to !== "cancelled" && this.requiredGate(t, t.stage, pol) && !this.isApproved(t.task_id, t.stage))
      return `stage '${t.stage}' requires human approval (approve_stage) before leaving it`;
    const route = t.route ? pol.routes[t.route] : null;
    if (route) {
      const known = new Set(Object.values(pol.routes).flatMap((r) => r.stages));
      if (forward && to !== "cancelled" && known.has(to) && !route.stages.includes(to))
        return `route '${t.route}' has no '${to}' stage (its stages: ${route.stages.join(" -> ") || "none"})`;
      if (route.dispatch === "analysis" && ["implementation", "test", "verification", "review"].includes(to))
        return `route '${t.route}' is analysis only: it never reaches '${to}'`;
      if (to === "done" && t.stage === "requirement" && route.dispatch !== "analysis") return `only an analysis-only route may finish from '${t.stage}'`;
      if (to === "done" && route.dispatch === "analysis") {
        const last = route.stages[route.stages.length - 1];
        if (!this.wf.db.prepare("SELECT 1 FROM stage_artifacts WHERE task_id=? AND stage=?").get(t.task_id, last)) return `route '${t.route}': the '${last}' document is not recorded yet`;
      }
    } else if (to === "done" && t.stage === "requirement") return "only an analysis-only route may finish from 'requirement'";
    const needed = route ? route.stages : isHeavy(t.flags, pol.triage) ? pol.heavy_pipeline : [];
    if (to === "implementation") {
      for (const s of needed) {
        const has = this.wf.db.prepare("SELECT 1 FROM stage_artifacts WHERE task_id=? AND stage=?").get(t.task_id, s);
        if (!has) return !route || t.route === "full" ? `heavy task: '${s}' artifact missing (heavy pipeline: ${needed.join(" -> ")})` : `route '${t.route}': '${s}' artifact missing (stages: ${needed.join(" -> ")})`;
      }
    }
    if (t.stage === "test" && to === "implementation" && t.retry_count >= pol.max_test_retries)
      return `max_test_retries (${pol.max_test_retries}) reached; transition to 'review' with needs_attention=true instead`;
    if (t.dispatch_status === "in-flight" && to !== "cancelled") return `dispatch ${t.dispatch_id} is still in-flight`;
    if (t.stage === "requirement" && forward && to !== "cancelled") {
      const g = this.wf.requirementGate(t.task_id);
      if (g.state === "failed")
        return `requirement quality gate: ${g.problems.join("; ")}. Answer the open questions or revise the requirement (answer_open_questions, or dispatch the requirement again with the feedback); only if the human says so, waive_requirement_gate${t.autonomous ? ". In an autonomous run park the task instead" : ""}`;
    }
    if (t.stage === "plan" && to === "implementation") {
      const g = this.wf.testLevelsGate(t.task_id);
      if (g.state === "failed")
        return `test levels gate (test_levels is on): ${g.problems.join("; ")}. Revise the plan's Test Plan (dispatch the plan again with this as feedback); only if the human says so, waive_test_levels_gate${t.autonomous ? ". In an autonomous run park the task instead" : ""}`;
    }
    const bug = t.kind === "bug" ? this.wf.bugs.view(t.task_id) : null;
    if (bug && t.stage === "implementation" && to === "test" && bug.reproduction === "missing")
      return "bug task: no reproduction yet. Write the failing test, run it red and call record_bug_reproduction; or, only if the human says it cannot be reproduced, record_cannot_reproduce";
    if (bug?.hotfix && t.stage === "review" && to === "done") {
      if (!featureState(t.project_root, "ci_gate").on) return "hotfix: ci_gate is off for this repo, and a hotfix never skips the CI gate";
      const last = this.wf.db.prepare("SELECT verdict FROM review_cycles WHERE task_id=? ORDER BY id DESC LIMIT 1").get(t.task_id) as { verdict: string } | undefined;
      if (last?.verdict !== "approve") return `hotfix: the independent AI review has not approved the change (${last ? `last verdict: ${last.verdict}` : "no review yet"}). Run dispatch_review_task and handle_review_result; a hotfix never skips the review`;
    }
    if (t.stage === "review" && to === "done" && featureState(t.project_root, "ci_gate").on) {
      const ci = this.wf.ciStatus(t.task_id);
      if (ci.gate !== "passed" && ci.gate !== "waived")
        return `ci_gate is on: the PR's required checks have not passed (${ci.gate === "none" ? "no CI result reported yet for this review" : `last result: ${ci.gate}`}). Read the PR's checks and call handle_ci_result; or, only if the human says so, waive_ci_gate`;
    }
    if (t.stage === "review" && to === "done" && featureState(t.project_root, "pr_feedback").on) {
      const b = this.wf.prFeedback.blocker(t.task_id);
      if (b) return b;
    }
    if (t.stage === "review" && to === "done" && t.parent_task_id) {
      const parent = this.wf.shape(this.wf.row(t.parent_task_id));
      if (parent.coordinated_release) {
        const waiting = this.wf.listChildren(parent.task_id).filter(
          (c) => c.task_id !== t.task_id && c.stage !== "review" && c.stage !== "done"
        );
        if (waiting.length) return `coordinated release: waiting on sibling(s) ${waiting.map((c) => c.task_id).join(", ")} to reach review`;
      }
    }
    return null;
  }
}
