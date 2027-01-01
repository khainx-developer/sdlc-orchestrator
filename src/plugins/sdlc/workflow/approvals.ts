import { fireHooks } from "../stores/hooks.js";
import { WorkflowError, ConflictError } from "../../../shared/errors.js";
import { AUTONOMOUS_PREFIX } from "./autonomy.js";
import type { Gates } from "./gates.js";
import type { Workflow } from "./service.js";
import { now } from "../../../shared/values.js";

export class Approvals {
  constructor(private wf: Workflow) {}

  approve(task_id: string, stage: string, approved_by: string, via: "mcp" | "ui" = "mcp") {
    const task = this.wf.shape(this.wf.row(task_id));
    if (stage === "verification" && via !== "ui") throw new WorkflowError("the verification stage is approved by the developer in the local UI, not from chat or by a run: ask the developer to open the UI and approve it there");
    if (approved_by.startsWith(AUTONOMOUS_PREFIX)) this.wf.autonomy.guardApproval(task_id, stage);
    const covered = (this.wf.db.prepare("SELECT MAX(version) AS v FROM stage_artifacts WHERE task_id=? AND stage=?").get(task_id, stage) as { v: number | null }).v ?? 0;
    this.wf.db.prepare("INSERT INTO approvals (task_id,stage,approved_by,created_at,artifact_version) VALUES (?,?,?,?,?)").run(task_id, stage, approved_by, now(), covered);
    void fireHooks("stage_approved", { project_root: task.project_root, task_id, stage });
    return { ok: true, task_id, stage, approved_by };
  }

  private gatesWaiting() {
    const pol = this.wf.policy();
    const out: { t: ReturnType<Workflow["shape"]>; g: NonNullable<ReturnType<Gates["requiredGate"]>>; hours: number }[] = [];
    const rows = this.wf.db.prepare("SELECT * FROM tasks").all() as any[];
    for (const r of rows) {
      if (pol.terminal_stages.includes(r.stage)) continue;
      const t = this.wf.shape(r);
      const g = this.wf.gates.requiredGate(t, t.stage, pol);
      if (!g || this.wf.gates.isApproved(t.task_id, t.stage)) continue;
      const hasArtifact = this.wf.db.prepare("SELECT 1 FROM stage_artifacts WHERE task_id=? AND stage=?").get(t.task_id, t.stage);
      if (!hasArtifact) continue;
      out.push({ t, g, hours: (Date.now() - Date.parse(t.stage_entered_at)) / 3.6e6 });
    }
    return out;
  }

  pendingGates() {
    return this.gatesWaiting().map(({ t, g, hours }) => ({
      task_id: t.task_id, stage: t.stage, title: t.title, project_root: t.project_root,
      waiting_hours: +hours.toFixed(1), auto_approve_after_hours: g.auto_approve_after_hours ?? null,
    }));
  }

  approveWaiting(task_id: string, stage: string, approved_by: string, seen_version: number) {
    if (!this.pendingGates().some((g) => g.task_id === task_id && g.stage === stage))
      throw new ConflictError(`no approval is waiting for the ${stage} of ${task_id} (it may be approved already, or the task moved on)`);
    const latest = this.wf.getArtifact(task_id, stage).version;
    if (latest !== seen_version) throw new ConflictError(`the ${stage} document changed (v${seen_version} -> v${latest}) since you read it; read the new version before approving`);
    return this.approve(task_id, stage, approved_by, "ui");
  }

  checkGates() {
    const events: object[] = [];
    for (const { t, g, hours } of this.gatesWaiting()) {
      if (t.stage !== "verification" && g.auto_approve_after_hours != null && hours >= g.auto_approve_after_hours) {
        this.approve(t.task_id, t.stage, "auto-timeout");
        events.push({ event: "auto_approved", task_id: t.task_id, stage: t.stage, title: t.title, waited_hours: +hours.toFixed(1) });
      } else {
        events.push({
          event: "awaiting_approval", task_id: t.task_id, stage: t.stage, title: t.title,
          waiting_hours: +hours.toFixed(1), auto_approve_after_hours: g.auto_approve_after_hours ?? null,
        });
      }
    }
    return events;
  }
}
