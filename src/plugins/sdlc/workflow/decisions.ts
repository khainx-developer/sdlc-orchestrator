import { redactSettings, workspaceOf } from "../../../config/config.js";
import { redactSecrets } from "../../../config/redact.js";
import { checkDecisions, type DecisionLine } from "../../../shared/decision-check.js";
import { WorkflowError } from "../../../shared/errors.js";
import { activeDecisions, addDecision, listDecisionsIn, retireDecision } from "../stores/decisions.js";
import { AUTONOMOUS_PREFIX } from "./autonomy.js";
import type { Workflow } from "./service.js";

export const DECISION_STAGES = ["requirement", "design", "plan"];
const MAX_TEXT = 600;
const MIN_REASON = 10;

const now = () => new Date().toISOString();

export interface DecisionGate {
  state: "off" | "no_document" | "passed" | "waived" | "failed";
  version?: number;
  lines: DecisionLine[];
  problems: string[];
  waived_reason?: string;
}

export interface RecordDecisionArgs {
  project_root: string;
  scope?: "project" | "all";
  rule?: string;
  why?: string;
  decided_by: string;
  source_task_id?: string;
  candidate_id?: number;
}

const waiverName = (stage: string) => `decisions:${stage}`;

export class Decisions {
  constructor(private wf: Workflow) {}

  private clean(root: string, text: string | null | undefined): string | null {
    const s = redactSecrets((text ?? "").replace(/\s+/g, " ").trim(), redactSettings(root).redact_extra).text;
    return s || null;
  }

  private human(name: string): string {
    const by = name.trim();
    if (!by) throw new WorkflowError("decided_by is empty: give the user's name");
    if (by.startsWith(AUTONOMOUS_PREFIX)) throw new WorkflowError("an autonomous run never adds or retires a decision: park it as a memory candidate (target decision) for the human");
    return by;
  }

  record(a: RecordDecisionArgs) {
    const by = this.human(a.decided_by);
    const candidate = a.candidate_id === undefined ? null : this.wf.candidates.pendingDecision(a.candidate_id);
    const rule = this.clean(a.project_root, a.rule ?? candidate?.note);
    const why = this.clean(a.project_root, a.why ?? candidate?.evidence);
    if (!rule) throw new WorkflowError("rule is empty: say in one sentence what every later task must do");
    for (const [name, text] of [["rule", rule], ["why", why]] as const)
      if (text && text.length > MAX_TEXT) throw new WorkflowError(`${name} is ${text.length} characters; keep it to ${MAX_TEXT}`);
    const source = a.source_task_id ?? candidate?.task_id ?? null;
    if (a.source_task_id) this.wf.getTask(a.source_task_id);
    const r = addDecision({ rule, why, decided_by: by, source_task_id: source }, a.scope === "all" ? undefined : a.project_root);
    if (candidate) this.wf.candidates.closeDecision(candidate.id, `recorded as decision ${r.decision.id}`);
    return { ...r, message: r.duplicate ? `${r.decision.id} already says this.` : `${r.decision.id} is in force: every later session gets it, and a requirement, design or plan that does not account for it cannot move on.` };
  }

  retire(project_root: string, id: string, decided_by: string, reason: string) {
    const by = this.human(decided_by);
    const why = this.clean(project_root, reason);
    if (!why || why.length < MIN_REASON) throw new WorkflowError("give the user's reason for retiring the decision (at least a short sentence); it is kept with the decision");
    const scope = id.trim().toUpperCase()[0];
    const workspace = workspaceOf(project_root);
    return retireDecision(id.trim(), by, why, scope === "G" ? undefined : scope === "W" && workspace ? workspace : project_root);
  }

  list(project_root: string) {
    const workspace = workspaceOf(project_root);
    const all = [...listDecisionsIn(project_root), ...(workspace ? listDecisionsIn(workspace) : []), ...listDecisionsIn()];
    return { in_force: all.filter((d) => d.status === "active"), retired: all.filter((d) => d.status === "retired") };
  }

  private latestVersion(task_id: string, stage: string): number | null {
    return (this.wf.db.prepare("SELECT MAX(version) AS v FROM stage_artifacts WHERE task_id=? AND stage=?").get(task_id, stage) as { v: number | null }).v;
  }

  gate(task_id: string, stage: string): DecisionGate {
    const t = this.wf.shape(this.wf.row(task_id));
    const inForce = DECISION_STAGES.includes(stage) ? activeDecisions(t.project_root) : [];
    if (!inForce.length) return { state: "off", lines: [], problems: [] };
    const version = this.latestVersion(task_id, stage);
    if (!version) return { state: "no_document", lines: [], problems: [] };
    const earlier = (s: string) => (s !== stage && this.latestVersion(task_id, s) ? (this.wf.getArtifact(task_id, s).content as string) : null);
    const check = checkDecisions(this.wf.getArtifact(task_id, stage, version).content, inForce, earlier);
    if (check.ok) return { state: "passed", version, lines: check.lines, problems: [] };
    const waiver = this.wf.gates.waiverFor(task_id, waiverName(stage), version);
    return waiver
      ? { state: "waived", version, lines: check.lines, problems: check.problems, waived_reason: waiver.reason }
      : { state: "failed", version, lines: check.lines, problems: check.problems };
  }

  waive(task_id: string, reason: string) {
    const t = this.wf.shape(this.wf.row(task_id));
    if (t.autonomous) throw new WorkflowError("an autonomous run never waives the decisions gate: park the task for the human instead");
    const g = this.gate(task_id, t.stage);
    if (g.state !== "failed") throw new WorkflowError(`the ${t.stage} does not fail the decisions gate (${g.state}); there is nothing to waive`);
    const why = this.clean(t.project_root, reason);
    if (!why || why.length < MIN_REASON) throw new WorkflowError("give the human's reason for waiving the decisions gate (at least a short sentence); it is logged");
    this.wf.db.prepare("INSERT INTO gate_waivers (task_id,gate,version,reason,created_at) VALUES (?,?,?,?,?)").run(task_id, waiverName(t.stage), g.version!, why.slice(0, 500), now());
    return { gate: this.gate(task_id, t.stage), message: `Waived for this version of the ${t.stage}. A revision and the next stage are checked again.` };
  }

  uncheckedIn(project_root: string, review: string): string[] {
    return activeDecisions(project_root).filter((d) => !new RegExp(`\\b${d.id}\\b`).test(review)).map((d) => d.id);
  }
}
