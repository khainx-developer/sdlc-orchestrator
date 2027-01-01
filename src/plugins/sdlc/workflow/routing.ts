import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { dataDir } from "../../../shared/paths.js";
import { WorkflowError } from "../../../shared/errors.js";
import { routingMode } from "../../../config/config.js";
import { redactSecrets } from "../../../config/redact.js";
import { appendAssessmentRecord, taskAssessment, type TaskRewrite } from "../stores/assessment-store.js";
import { parseRequest, type Assessment, type AssessedRequest } from "../../../shared/assessment.js";
import type { AssessmentState } from "../../../shared/tier.js";
import { routeFor } from "./triage.js";
import { chooseRoute, type RouteChoice } from "./router.js";
import { policyVersion, type Policy, type RouteName } from "./policy.js";
import { AUTONOMOUS_PREFIX } from "./autonomy.js";
import type { Flags, Workflow } from "./service.js";
import { attempt } from "../../../shared/attempt.js";
import { now, toJson as j } from "../../../shared/values.js";

export class Routing {
  constructor(private wf: Workflow) {}

  routeTask(task_id: string, a: { status: AssessmentState; assessment?: Assessment | null }): RouteChoice | null {
    const t = this.wf.shape(this.wf.row(task_id));
    if (t.route_source !== "triage" || this.wf.bugs.view(task_id)?.hotfix || !this.untouched(task_id, t.dispatch_id)) return null;
    const pol = this.wf.policy();
    const flags = this.measure(task_id, t.flags, a.assessment);
    const choice = routingMode(t.project_root) === "assessment" && t.kind !== "bug"
      ? chooseRoute({
          kind: /^\s*Kind:\s*investigation\b/i.test(t.description ?? "") ? "investigation" : t.kind, status: a.status, assessment: a.assessment, flags,
          retried_after_test_failure: t.retry_count > 0, rewrite: taskAssessment(task_id).rewrite.status, routes: pol.routes, triage: pol.triage,
        })
      : this.routeBySize(t.route, flags, pol);
    if (flags !== t.flags) this.logTriage(task_id, flags, routeFor(flags, pol.triage).heavy);
    if (!choice) return null;
    const stage = this.startStage(pol, choice.route);
    const at = now();
    this.wf.db.prepare("UPDATE tasks SET route=?, route_reasons_json=?, route_source='assessment', stage=?, stage_entered_at=?, updated_at=? WHERE task_id=?").run(choice.route, j(choice.reasons), stage, at, at, task_id);
    this.wf.db.prepare("INSERT INTO transitions (task_id,from_stage,to_stage,reason,policy_version,created_at) VALUES (?,?,?,?,?,?)")
      .run(task_id, t.stage, stage, `route: ${choice.route} on the ${choice.tier} tier (${choice.reasons.join(", ")})`, policyVersion(pol), at);
    return choice;
  }

  private untouched(task_id: string, dispatch_id: string | null): boolean {
    return !dispatch_id
      && !this.wf.db.prepare("SELECT 1 FROM stage_artifacts WHERE task_id=?").get(task_id)
      && !this.wf.db.prepare("SELECT 1 FROM approvals WHERE task_id=?").get(task_id)
      && (this.wf.db.prepare("SELECT COUNT(*) AS n FROM transitions WHERE task_id=?").get(task_id) as { n: number }).n === 1;
  }

  private measure(task_id: string, flags: Flags, a?: Assessment | null): Flags {
    if (flags.computed || a?.files_affected === undefined || a.has_precedent === undefined) return flags;
    const size = { files_affected: a.files_affected, has_precedent: a.has_precedent };
    const measured: Flags = { ...flags, ...size, computed: size, estimated: { files_affected: flags.files_affected, has_precedent: flags.has_precedent } };
    this.wf.db.prepare("UPDATE tasks SET flags_json=? WHERE task_id=?").run(j(measured), task_id);
    return measured;
  }

  private routeBySize(current: string | null, flags: Flags, pol: Policy): RouteChoice | null {
    const r = routeFor(flags, pol.triage);
    return r.heavy && current !== "full" ? { route: "full", tier: pol.routes.full.tier, reasons: r.reasons } : null;
  }

  startStage(pol: Policy, route: RouteName): string {
    return route === "full" ? pol.heavy_start_stage : pol.routes[route].stages[0] ?? pol.light_start_stage;
  }

  logTriage(task_id: string, f: Flags, heavy: boolean) {
    attempt(() => writeFileSync(join(dataDir(), "triage-log.jsonl"), JSON.stringify({ at: now(), task_id, estimated: f.estimated, computed: f.computed, route: heavy ? "heavy" : "light" }) + "\n", { flag: "a" }));
  }

  rewriteView(task_id: string): TaskRewrite {
    this.wf.row(task_id);
    return taskAssessment(task_id).rewrite;
  }

  decideRewrite(task_id: string, a: { decision: "approved" | "rejected"; by: string; edited?: unknown }): TaskRewrite {
    this.wf.row(task_id);
    const cur = taskAssessment(task_id);
    if (cur.rewrite.status === "none") throw new WorkflowError(`task ${task_id} has no rewritten request to decide on`);
    if (cur.rewrite.status !== "pending") throw new WorkflowError(`the rewritten request of ${task_id} is already ${cur.rewrite.status} by ${cur.rewrite.decided_by}`);
    const by = a.by.trim();
    if (!by) throw new WorkflowError("say who decides: the name of the user who approved or rejected the rewritten request");
    if (by.startsWith(AUTONOMOUS_PREFIX)) throw new WorkflowError("the rewritten request is approved by the user, never by an autonomous run: park the task and ask them");
    if (a.decision !== "approved" && a.decision !== "rejected") throw new WorkflowError("decision must be approved or rejected");
    let request: AssessedRequest | undefined;
    if (a.edited !== undefined) {
      if (a.decision === "rejected") throw new WorkflowError("a rejected rewrite cannot carry an edit: approve the edited version instead");
      const parsed = parseRequest(a.edited);
      if (!parsed) throw new WorkflowError("the edited request needs a non-empty goal and the lists acceptance_criteria, out_of_scope and open_questions (text items, at most 20, each at most 500 characters; goal at most 1000)");
      const clean = (s: string) => redactSecrets(s).text;
      request = { goal: clean(parsed.goal), acceptance_criteria: parsed.acceptance_criteria.map(clean), out_of_scope: parsed.out_of_scope.map(clean), open_questions: parsed.open_questions.map(clean) };
    }
    appendAssessmentRecord({ type: "decision", at: now(), task_id, assessment_id: cur.assessment_id!, decision: a.decision, by, edited: !!request, ...(request ? { request } : {}) });
    return taskAssessment(task_id).rewrite;
  }
}
