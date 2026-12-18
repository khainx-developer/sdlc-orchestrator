import { WorkflowError } from "../../../shared/errors.js";
import type { Workflow } from "./service.js";

const now = () => new Date().toISOString();
const j = (v: unknown) => (v === undefined ? null : JSON.stringify(v));

export class Changes {
  constructor(private wf: Workflow) {}

  record(task_id: string, request: string, affects?: string) {
    const t = this.wf.shape(this.wf.row(task_id));
    if (!request.trim()) throw new WorkflowError("request must not be empty");
    const r = this.wf.db.prepare("INSERT INTO change_requests (task_id,stage,request,affects,created_at) VALUES (?,?,?,?,?)").run(task_id, t.stage, request.trim(), affects?.trim() || null, now());
    this.wf.db.prepare("INSERT INTO search_fts (kind,task_id,project_root,stage,text) VALUES ('change',?,?,?,?)").run(task_id, t.project_root, t.stage, `${request}\n${affects ?? ""}`);
    return { ok: true, id: Number(r.lastInsertRowid), changes: this.list(task_id) };
  }

  list(task_id: string, all = false) {
    return this.wf.db.prepare(`SELECT id, stage, request, affects, status, folded_into, created_at FROM change_requests WHERE task_id=? ${all ? "" : "AND status='active'"} ORDER BY id`).all(task_id) as any[];
  }

  fold(task_id: string, folded_into: string, ids?: number[]) {
    this.wf.row(task_id);
    const active = this.list(task_id).filter((c) => !ids || ids.includes(c.id));
    for (const c of active) this.wf.db.prepare("UPDATE change_requests SET status='folded', folded_into=? WHERE id=?").run(folded_into, c.id);
    return { ok: true, folded: active.map((c) => c.id) };
  }

  recordEdgeCase(task_id: string, description: string, decision: string, reasoning: string) {
    const t = this.wf.shape(this.wf.row(task_id));
    this.wf.db
      .prepare("INSERT INTO edge_cases (task_id,description,decision,reasoning,created_at) VALUES (?,?,?,?,?)")
      .run(task_id, description, decision, reasoning, now());
    this.wf.db
      .prepare("INSERT INTO search_fts (kind,task_id,project_root,stage,text) VALUES ('edge_case',?,?,?,?)")
      .run(task_id, t.project_root, t.stage, `${description}\n${decision}\n${reasoning}`);
    return { ok: true };
  }

  updateLinkedRefs(task_id: string, patch: Record<string, unknown>) {
    const t = this.wf.shape(this.wf.row(task_id));
    this.wf.db.prepare("UPDATE tasks SET linked_refs_json=?, updated_at=? WHERE task_id=?").run(j({ ...t.linked_refs, ...patch }), now(), task_id);
    return this.wf.getTask(task_id);
  }
}
