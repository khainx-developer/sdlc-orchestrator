import { featureState } from "../../../config/config.js";
import { requireFeature } from "./features.js";
import { redactSecrets } from "../../../config/redact.js";
import { WorkflowError } from "../../../shared/errors.js";
import { DECISION_STAGES } from "./decisions.js";
import { checkRequirement } from "./requirement-gate.js";
import { checkTestLevels, type TestLevel } from "../../../shared/test-levels.js";
import type { Policy } from "./policy.js";
import { routeFor, type TriageRules } from "./triage.js";
import type { Flags, TaskShape, Workflow } from "./service.js";

const now = () => new Date().toISOString();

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
      .prepare("SELECT created_at, artifact_version FROM approvals WHERE task_id=? AND stage=? ORDER BY id DESC LIMIT 1")
      .get(task_id, stage) as any;
    if (!a) return false;
    const art = this.wf.db.prepare("SELECT MAX(version) AS v, MAX(created_at) AS c FROM stage_artifacts WHERE task_id=? AND stage=?").get(task_id, stage) as any;
    if (!art?.v) return true;
    if (a.artifact_version === null || a.artifact_version === undefined) return a.created_at >= art.c;
    return a.artifact_version >= art.v;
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
        return `requirement quality gate: ${g.problems.join("; ")}. Answer the open questions or revise the requirement (answer_open_questions, or dispatch the requirement again with the feedback); only if the human says so, waive_gate with gate "requirement"${t.autonomous ? ". In an autonomous run park the task instead" : ""}`;
    }
    if (DECISION_STAGES.includes(t.stage) && forward && to !== "cancelled") {
      const g = this.wf.decisions.gate(t.task_id, t.stage);
      if (g.state === "failed")
        return `decisions gate: ${g.problems.join("; ")}. Revise the ${t.stage} so that it accounts for every project decision, or answer the question about the conflict; only if the human says so, waive_gate with gate "decisions"${t.autonomous ? ". In an autonomous run park the task instead" : ""}`;
    }
    if (t.stage === "plan" && to === "implementation") {
      const g = this.wf.testLevelsGate(t.task_id);
      if (g.state === "failed")
        return `test levels gate (test_levels is on): ${g.problems.join("; ")}. Revise the plan's Test Plan (dispatch the plan again with this as feedback); only if the human says so, waive_gate with gate "test_levels"${t.autonomous ? ". In an autonomous run park the task instead" : ""}`;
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
        return `ci_gate is on: the PR's required checks have not passed (${ci.gate === "none" ? "no CI result reported yet for this review" : `last result: ${ci.gate}`}). Read the PR's checks and call handle_ci_result; or, only if the human says so, waive_gate with gate "ci"`;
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

  requirementGate(task_id: string): { state: "passed" | "waived" | "failed" | "no_document"; version?: number; criteria?: string[]; problems: string[]; open_questions?: { id: string; question: string }[]; waived_reason?: string } {
    this.wf.row(task_id);
    const latest = this.wf.db.prepare("SELECT MAX(version) AS v FROM stage_artifacts WHERE task_id=? AND stage='requirement'").get(task_id) as { v: number | null };
    if (!latest.v) return { state: "no_document", problems: [] };
    const doc = this.wf.getArtifact(task_id, "requirement", latest.v);
    const c = checkRequirement(doc.content);
    const base = { version: latest.v, criteria: c.criteria, open_questions: c.open_questions.map((q) => ({ id: q.id, question: q.question })) };
    if (c.ok) return { state: "passed", ...base, problems: [] };
    const w = this.waiverFor(task_id, "requirement", latest.v);
    if (w) return { state: "waived", ...base, problems: c.problems, waived_reason: w.reason };
    return { state: "failed", ...base, problems: c.problems };
  }

  waiverFor(task_id: string, gate: string, version: number) {
    return this.wf.db.prepare("SELECT reason FROM gate_waivers WHERE task_id=? AND gate=? AND version=? ORDER BY id DESC LIMIT 1").get(task_id, gate, version) as { reason: string } | undefined;
  }

  testLevelsGate(task_id: string): { state: "off" | "no_document" | "passed" | "waived" | "failed"; version?: number; coverage?: Record<string, TestLevel[]>; problems: string[]; waived_reason?: string } {
    const t = this.wf.shape(this.wf.row(task_id));
    if (!featureState(t.project_root, "test_levels").on) return { state: "off", problems: [] };
    const latest = this.wf.db.prepare("SELECT MAX(version) AS v FROM stage_artifacts WHERE task_id=? AND stage='plan'").get(task_id) as { v: number | null };
    if (!latest.v) return { state: "no_document", problems: [] };
    const hasReq = this.wf.db.prepare("SELECT 1 FROM stage_artifacts WHERE task_id=? AND stage='requirement'").get(task_id);
    const c = checkTestLevels(this.wf.getArtifact(task_id, "plan", latest.v).content, hasReq ? this.wf.getArtifact(task_id, "requirement").content : null);
    if (c.ok) return { state: "passed", version: latest.v, coverage: c.coverage, problems: [] };
    const w = this.waiverFor(task_id, "test_levels", latest.v);
    return w ? { state: "waived", version: latest.v, coverage: c.coverage, problems: c.problems, waived_reason: w.reason } : { state: "failed", version: latest.v, coverage: c.coverage, problems: c.problems };
  }

  testLevelsReport(task_id: string) {
    const g = this.testLevelsGate(task_id);
    if (g.state === "off") requireFeature(this.wf.getTask(task_id).project_root, "test_levels");
    return g;
  }

  waiveTestLevelsGate(task_id: string, reason: string) {
    const t = this.wf.shape(this.wf.row(task_id));
    requireFeature(t.project_root, "test_levels");
    if (t.autonomous) throw new WorkflowError("an autonomous run never waives the test levels gate: park the task for the human instead");
    const g = this.testLevelsGate(task_id);
    if (g.state === "no_document") throw new WorkflowError(`task ${task_id} has no plan to waive the gate for`);
    if (g.state === "passed") throw new WorkflowError("the plan passes the test levels gate; there is nothing to waive");
    const why = redactSecrets(reason ?? "").text.replace(/\s+/g, " ").trim();
    if (why.length < 10) throw new WorkflowError("give the human's reason for waiving the test levels gate (at least a short sentence); it is logged");
    this.wf.db.prepare("INSERT INTO gate_waivers (task_id,gate,version,reason,created_at) VALUES (?,?,?,?,?)").run(task_id, "test_levels", g.version!, why.slice(0, 500), now());
    return { gate: this.testLevelsGate(task_id), message: "Waived for this version of the plan. A revised plan is checked again." };
  }

  waiveRequirementGate(task_id: string, reason: string) {
    const t = this.wf.shape(this.wf.row(task_id));
    if (t.autonomous) throw new WorkflowError("an autonomous run never waives the requirement gate: park the task for the human instead");
    const g = this.requirementGate(task_id);
    if (g.state === "no_document") throw new WorkflowError(`task ${task_id} has no requirement document to waive the gate for`);
    if (g.state === "passed") throw new WorkflowError("the requirement passes the gate; there is nothing to waive");
    const why = redactSecrets(reason ?? "").text.replace(/\s+/g, " ").trim();
    if (why.length < 10) throw new WorkflowError("give the human's reason for waiving the requirement gate (at least a short sentence); it is logged");
    this.wf.db.prepare("INSERT INTO gate_waivers (task_id,gate,version,reason,created_at) VALUES (?,?,?,?,?)").run(task_id, "requirement", g.version!, why.slice(0, 500), now());
    return { gate: this.requirementGate(task_id), message: "Waived for this version of the requirement. A revised requirement is checked again." };
  }
}
