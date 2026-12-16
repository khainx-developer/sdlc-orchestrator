import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { dataDir, normRoot } from "../../../shared/paths.js";
import { WorkflowError } from "../../../shared/errors.js";
import { redactSecrets } from "../../../config/redact.js";
import { readDispatchMeta } from "../stores/dispatch-store.js";
import { appendAssessmentRecord, taskAssessment, type TaskRewrite } from "../stores/assessment-store.js";
import { parseRequest, type Assessment, type AssessedRequest } from "../../../shared/assessment.js";
import type { AssessmentState } from "../../../shared/tier.js";
import { parseTriageAnalysis, type ComputedTriage } from "./triage.js";
import { chooseRoute, type RouteChoice } from "./router.js";
import { policyVersion, type Policy, type RouteName } from "./policy.js";
import { AUTONOMOUS_PREFIX } from "./autonomy.js";
import type { Flags, Workflow } from "./service.js";

const now = () => new Date().toISOString();
const j = (v: unknown) => (v === undefined ? null : JSON.stringify(v));

export class Routing {
  constructor(private wf: Workflow) {}

  routeTask(task_id: string, a: { status: AssessmentState; assessment?: Assessment | null }): RouteChoice | null {
    const t = this.wf.shape(this.wf.row(task_id));
    if (t.route_source !== "triage" || t.kind === "bug") return null;
    const untouched = !this.wf.db.prepare("SELECT 1 FROM stage_artifacts WHERE task_id=?").get(task_id)
      && !this.wf.db.prepare("SELECT 1 FROM approvals WHERE task_id=?").get(task_id)
      && !t.dispatch_id
      && (this.wf.db.prepare("SELECT COUNT(*) AS n FROM transitions WHERE task_id=?").get(task_id) as { n: number }).n === 1;
    if (!untouched) return null;
    const pol = this.wf.policy();
    const choice = chooseRoute({
      kind: /^\s*Kind:\s*investigation\b/i.test(t.description ?? "") ? "investigation" : t.kind, status: a.status, assessment: a.assessment, flags: t.flags,
      retried_after_test_failure: t.retry_count > 0, rewrite: taskAssessment(task_id).rewrite.status, routes: pol.routes, triage: pol.triage,
    });
    const stage = this.startStage(pol, choice.route);
    const at = now();
    this.wf.db.prepare("UPDATE tasks SET route=?, route_reasons_json=?, route_source='assessment', stage=?, stage_entered_at=?, updated_at=? WHERE task_id=?").run(choice.route, j(choice.reasons), stage, at, at, task_id);
    this.wf.db.prepare("INSERT INTO transitions (task_id,from_stage,to_stage,reason,policy_version,created_at) VALUES (?,?,?,?,?,?)")
      .run(task_id, t.stage, stage, `route: ${choice.route} on the ${choice.tier} tier (${choice.reasons.join(", ")})`, policyVersion(pol), at);
    return choice;
  }

  startStage(pol: Policy, route: RouteName): string {
    return route === "full" ? pol.heavy_start_stage : pol.routes[route].stages[0] ?? pol.light_start_stage;
  }

  computedTriage(dispatch_id: string, project_root: string): ComputedTriage {
    let m;
    try { m = readDispatchMeta(dispatch_id); } catch { throw new WorkflowError(`unknown triage dispatch '${dispatch_id}'`); }
    if (m.kind !== "analysis") throw new WorkflowError(`dispatch ${dispatch_id} is a ${m.kind} dispatch, not a triage analysis`);
    if (normRoot(m.project_root) !== normRoot(project_root)) throw new WorkflowError(`dispatch ${dispatch_id} analysed ${m.project_root}, not ${project_root}`);
    if (m.status !== "completed") throw new WorkflowError(`triage dispatch ${dispatch_id} is ${m.status}${m.error ? `: ${m.error}` : ""}; create the task without triage_dispatch_id to use the text estimate`);
    const parsed = parseTriageAnalysis(m.artifact ?? "");
    if (!parsed) throw new WorkflowError(`triage dispatch ${dispatch_id} has no readable "files_affected: N" and "has_precedent: yes|no" lines; create the task without triage_dispatch_id to use the text estimate`);
    return { ...parsed, dispatch_id };
  }

  logTriage(task_id: string, f: Flags, heavy: boolean) {
    try {
      writeFileSync(join(dataDir(), "triage-log.jsonl"), JSON.stringify({ at: now(), task_id, estimated: f.estimated, computed: f.computed, route: heavy ? "heavy" : "light" }) + "\n", { flag: "a" });
    } catch { /* a log that cannot be written must not block task creation */ }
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
