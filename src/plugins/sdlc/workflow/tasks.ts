import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { normRoot } from "../../../shared/paths.js";
import { WorkflowError } from "../../../shared/errors.js";
import { loadConfig, routingMode } from "../../../config/config.js";
import { requireFeature } from "./features.js";
import { markAssessmentRequired } from "../stores/assessment-store.js";
import { routeFor } from "./triage.js";
import { policyVersion, type RouteName } from "./policy.js";
import type { TaskKind } from "./bug.js";
import { droppedKeywords } from "./autonomy.js";
import { ARTIFACTS_DIR, artifactRel, artifactAbs } from "./artifact-paths.js";
import type { Flags, Workflow } from "./service.js";
import { now, toJson as j } from "../../../shared/values.js";

export const DEVELOPER = "developer";
export const TABLES_DELETED_WITH_TASK: readonly string[] = [
  "transitions", "stage_artifacts", "edge_cases", "change_requests", "approvals", "lesson_runs",
  "review_cycles", "ci_cycles", "gate_waivers", "pr_feedback_replies", "pr_feedback_items", "autonomy_log", "autonomy_run_dispatches", "search_fts",
];
export const TABLES_THAT_BLOCK_DELETION: readonly string[] = ["deployments"];

type TaskText = { title: string; description: string | null };

const kindMarker = (description: string | null) => /^\s*Kind:\s*(\w+)/i.exec(description ?? "")?.[1]?.toLowerCase() ?? null;

export class Tasks {
  constructor(private wf: Workflow) {}

  createTask(a: {
    project_root: string;
    title: string;
    description?: string;
    source: "jira" | "github" | "adhoc";
    flags: Flags;
    linked_refs?: object;
    parent_task_id?: string;
    related_repos?: string[];
    coordinated_release?: boolean;
    base_branch?: string;
    kind?: TaskKind;
    hotfix?: boolean;
  }) {
    const pol = this.wf.policy();
    const kind: TaskKind = a.kind ?? "feature";
    if (!["feature", "bug"].includes(kind)) throw new WorkflowError(`kind must be feature or bug`);
    if (a.hotfix && kind !== "bug") throw new WorkflowError("hotfix applies to a bug task: pass kind \"bug\"");
    if (a.hotfix) requireFeature(a.project_root, "ci_gate");
    if (a.parent_task_id) {
      this.wf.row(a.parent_task_id);
      const hasBreakdown = this.wf.db.prepare("SELECT 1 FROM stage_artifacts WHERE task_id=? AND stage='breakdown'").get(a.parent_task_id);
      if (hasBreakdown && !this.wf.gates.isApproved(a.parent_task_id, "breakdown"))
        throw new WorkflowError(`the breakdown of ${a.parent_task_id} has not been approved: show the parts to the human and call approve_stage(task_id, "breakdown", <name>) when they agree (a revised breakdown needs approving again)`);
    }
    let inherit: { run_id: string } | null = null;
    if (a.parent_task_id) {
      const parent = this.wf.shape(this.wf.row(a.parent_task_id));
      if (parent.autonomous && parent.run_id) {
        const kids = this.listChildren(a.parent_task_id).length;
        if (kids >= pol.autonomy.max_children)
          throw new WorkflowError(`${a.parent_task_id} already has ${kids} children, the most an autonomous run may create (policy.autonomy.max_children); park the parent for a human`);
        inherit = { run_id: parent.run_id };
      }
    }
    const flags = a.flags;
    const route = routeFor(flags, pol.triage);
    const heavy = route.heavy;
    const forced = routingMode(a.project_root) === "full" && !a.hotfix;
    const routeName: RouteName = forced || (heavy && !a.hotfix) ? "full" : "direct";
    const routeReasons = forced ? ["routing is set to full"] : a.hotfix ? ["hotfix"] : route.reasons.length ? route.reasons : ["triage: light pipeline"];
    const stage = this.wf.routing.startStage(pol, routeName);
    const id = `task_${randomUUID().slice(0, 8)}`;
    const t = now();
    this.wf.db
      .prepare(
        `INSERT INTO tasks (task_id,project_root,parent_task_id,title,description,source,stage,stage_entered_at,
      flags_json,linked_refs_json,related_repos_json,coordinated_release,base_branch,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
      )
      .run(
        id, normRoot(a.project_root), a.parent_task_id ?? null, a.title, a.description ?? null, a.source, stage, t,
        j(flags), j(a.linked_refs ?? {}), j(a.related_repos ?? []), a.coordinated_release ? 1 : 0, a.base_branch?.trim() || this.currentBase(a.project_root), t, t
      );
    this.wf.db.prepare("UPDATE tasks SET route=?, route_reasons_json=?, route_source=? WHERE task_id=?").run(routeName, j(routeReasons), forced ? "setting" : "triage", id);
    this.wf.db
      .prepare("INSERT INTO transitions (task_id,from_stage,to_stage,reason,policy_version,created_at) VALUES (?,?,?,?,?,?)")
      .run(id, null, stage, `triage: ${heavy ? "heavy" : "light"} pipeline${heavy ? ` (${route.reasons.join(", ")})` : ""}`, policyVersion(pol), t);
    if (kind === "bug") this.wf.db.prepare("UPDATE tasks SET kind='bug', hotfix=? WHERE task_id=?").run(a.hotfix ? 1 : 0, id);
    if (inherit) this.wf.autonomy.enroll(id, inherit.run_id);
    markAssessmentRequired(id);
    return this.getTask(id);
  }

  getTask(task_id: string) {
    const t = this.wf.shape(this.wf.row(task_id));
    const children = this.listChildren(task_id);
    const last = this.wf.db.prepare("SELECT * FROM edge_cases WHERE task_id=? ORDER BY id DESC LIMIT 1").get(task_id);
    const history = this.wf.db
      .prepare("SELECT from_stage,to_stage,reason,policy_version,created_at FROM transitions WHERE task_id=? ORDER BY id")
      .all(task_id);
    const artifacts = (this.wf.db
      .prepare("SELECT stage, MAX(version) AS latest_version FROM stage_artifacts WHERE task_id=? GROUP BY stage")
      .all(task_id) as { stage: string; latest_version: number }[])
      .map((a) => ({ ...a, path: artifactAbs(artifactRel(task_id, a.stage, a.latest_version)) }));
    const changes = this.wf.listChanges(task_id);
    return { ...t, children, last_edge_case: last ?? null, history, artifacts, changes: changes.length ? changes : undefined,
      changes_note: changes.length ? "These change requests were made after the documents were written and supersede them where they conflict. Pass them to coding and review sessions." : undefined };
  }

  findTask(ref: string) {
    const byId = this.wf.db.prepare("SELECT task_id FROM tasks WHERE task_id=?").get(ref) as any;
    if (byId) return this.getTask(byId.task_id);
    const issue = /^#(\d+)$/.exec(ref.trim())?.[1] ?? "";
    const rows = this.wf.db
      .prepare(
        `SELECT task_id FROM tasks WHERE json_extract(linked_refs_json,'$.jira_key')=? OR CAST(json_extract(linked_refs_json,'$.pr_number') AS TEXT)=? OR CAST(json_extract(linked_refs_json,'$.github_issue') AS TEXT)=? ORDER BY created_at DESC`
      )
      .all(ref, ref, issue) as any[];
    if (!rows.length) throw new WorkflowError(`no task matches '${ref}'`);
    return this.getTask(rows[0].task_id);
  }

  listPending(project_root: string) {
    const term = this.wf.policy().terminal_stages;
    const rows = this.wf.db.prepare("SELECT * FROM tasks WHERE project_root=? ORDER BY created_at").all(normRoot(project_root)) as any[];
    return rows.filter((r) => !term.includes(r.stage)).map((r) => this.wf.shape(r));
  }

  listChildren(task_id: string) {
    return (this.wf.db.prepare("SELECT * FROM tasks WHERE parent_task_id=? ORDER BY created_at").all(task_id) as any[]).map((r) => {
      const s = this.wf.shape(r);
      return { task_id: s.task_id, title: s.title, stage: s.stage, needs_attention: s.needs_attention, project_root: s.project_root };
    });
  }

  listTasks(f: { project_root?: string; stage?: string; all?: boolean } = {}) {
    const term = this.wf.policy().terminal_stages;
    const rows = (f.project_root
      ? this.wf.db.prepare("SELECT * FROM tasks WHERE project_root=? ORDER BY created_at DESC").all(normRoot(f.project_root))
      : this.wf.db.prepare("SELECT * FROM tasks ORDER BY created_at DESC").all()) as any[];
    return rows
      .filter((r) => (f.all || !term.includes(r.stage)) && (!f.stage || r.stage === f.stage))
      .map((r) => this.wf.shape(r));
  }

  editTask(task_id: string, patch: { title?: string; description?: string }, edited_by: string) {
    const t = this.wf.shape(this.wf.row(task_id));
    if (patch.title === undefined && patch.description === undefined) throw new WorkflowError("nothing to change: give a new title or description");
    if (patch.title !== undefined && !patch.title.trim()) throw new WorkflowError("title must not be empty");
    const title = patch.title?.trim() ?? t.title;
    const description = patch.description === undefined ? t.description : patch.description.trim() || null;
    if (edited_by !== DEVELOPER) this.guardAgentEdit(task_id, t, { title, description });
    this.wf.db.prepare("UPDATE tasks SET title=?, description=?, updated_at=? WHERE task_id=?").run(title, description, now(), task_id);
    this.wf.autonomy.log(t.run_id, task_id, "task_edited", `title or description edited by ${edited_by}`, { before: { title: t.title, description: t.description }, after: { title, description } });
    return this.getTask(task_id);
  }

  private guardAgentEdit(task_id: string, before: TaskText, after: TaskText) {
    const fix = `the developer can make this edit: sdlc-orchestrator tasks edit ${task_id}`;
    const text = (x: TaskText) => `${x.title}\n${x.description ?? ""}`;
    const dropped = droppedKeywords(text(before), text(after), this.wf.policy().autonomy.never_autonomous.keywords);
    if (dropped.length) throw new WorkflowError(`the edit removes '${dropped.join("', '")}', which keeps this task out of unattended approval (policy.autonomy.never_autonomous); ${fix}`);
    if (kindMarker(before.description) !== kindMarker(after.description)) throw new WorkflowError(`the edit changes the 'Kind:' line, which decides the task's pipeline; ${fix}`);
  }

  setBase(task_id: string, base_branch: string) {
    this.wf.row(task_id);
    const b = base_branch.trim();
    if (!b || /[\s~^:?*[\]\\]|\.\.|^-/.test(b)) throw new WorkflowError(`'${base_branch}' is not a valid branch name`);
    this.wf.db.prepare("UPDATE tasks SET base_branch=?, updated_at=? WHERE task_id=?").run(b, now(), task_id);
    return this.getTask(task_id);
  }

  currentBase(project_root: string): string | null {
    let current: string;
    try { current = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: project_root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); }
    catch { return null; }
    if (!current || current === "HEAD") return null;
    const other = this.listPending(project_root).find((t) => t.branch === current);
    return other ? other.base_branch : current;
  }

  resolveRepo(ref: { project_root?: string; repo?: string }): string {
    if (ref.project_root) return ref.project_root;
    const name = ref.repo?.trim();
    if (!name) throw new WorkflowError("pass project_root (absolute path) or repo (a name from list_projects)");
    const roots = Object.keys(loadConfig().projects ?? {});
    const last = (r: string) => r.split(/[\\/]/).filter(Boolean).pop()?.toLowerCase();
    const hits = roots.filter((r) => last(r) === name.toLowerCase());
    if (hits.length === 1) return hits[0];
    if (hits.length > 1) throw new WorkflowError(`repo "${name}" is ambiguous (${hits.join(", ")}): pass project_root`);
    throw new WorkflowError(`repo "${name}" is not registered: call list_projects or pass project_root as an absolute path`);
  }

  setDispatch(task_id: string, dispatch_id: string | null, status: "in-flight" | "completed" | "failed" | null, target_files?: string[]) {
    const t = this.wf.shape(this.wf.row(task_id));
    if (status === "in-flight" && t.dispatch_status === "in-flight")
      throw new WorkflowError(`task already has in-flight dispatch ${t.dispatch_id}; check it before dispatching again`);
    this.wf.db
      .prepare("UPDATE tasks SET dispatch_id=?, dispatch_status=?, target_files_json=COALESCE(?,target_files_json), updated_at=? WHERE task_id=?")
      .run(dispatch_id, status, target_files ? j(target_files) : null, now(), task_id);
    return this.getTask(task_id);
  }

  deleteTask(task_id: string, include_children = false) {
    const t = this.wf.shape(this.wf.row(task_id));
    const kids = this.listChildren(task_id);
    if (kids.length && !include_children)
      throw new WorkflowError(`task has ${kids.length} child task(s) (${kids.map((k) => k.task_id).join(", ")}); remove them too with include_children=true, or remove them first`);
    const ids = [task_id, ...kids.map((k) => k.task_id)];
    for (const id of ids) {
      const r = this.wf.shape(this.wf.row(id));
      if (r.dispatch_status === "in-flight") throw new WorkflowError(`task ${id} has an in-flight dispatch (${r.dispatch_id}); wait for it or cancel the task first`);
    }
    for (const k of kids) this.refuseNestedChildren(k.task_id);
    for (const id of ids) this.refuseDeployRecords(id);
    this.wf.db.exec("BEGIN");
    try {
      for (const id of [...ids].reverse()) {
        this.wf.autonomy.keepUsageOfDeletedTask(id);
        for (const table of TABLES_DELETED_WITH_TASK)
          this.wf.db.prepare(`DELETE FROM ${table} WHERE task_id=?`).run(id);
        this.wf.db.prepare("DELETE FROM tasks WHERE task_id=?").run(id);
      }
      this.wf.db.exec("COMMIT");
    } catch (e) { this.wf.db.exec("ROLLBACK"); throw e; }
    for (const id of ids) rmSync(artifactAbs(`${ARTIFACTS_DIR}/${id}`), { recursive: true, force: true });
    return { removed: ids, title: t.title, note: (t.branch ? `git branch ${t.branch} (if any)` : "its git branch (if any)") + " was NOT deleted" };
  }

  private refuseNestedChildren(child_id: string): void {
    const nested = this.listChildren(child_id);
    if (nested.length) throw new WorkflowError(`child task ${child_id} has ${nested.length} child task(s) of its own (${nested.map((k) => k.task_id).join(", ")}); remove ${child_id} and its children first`);
  }

  private refuseDeployRecords(task_id: string): void {
    for (const table of TABLES_THAT_BLOCK_DELETION)
      if (this.wf.db.prepare(`SELECT 1 FROM ${table} WHERE task_id=?`).get(task_id))
        throw new WorkflowError(`task ${task_id} has a deploy record, which later deploys and rollbacks of this repo rely on, so it cannot be removed`);
  }

  requireImplementationStage(task_id: string): void {
    const t = this.wf.shape(this.wf.row(task_id));
    const stages = this.wf.policy().stages;
    const at = stages.indexOf(t.stage);
    const implementation = stages.indexOf("implementation");
    if (at < 0 || implementation < 0 || at >= implementation) return;
    throw new WorkflowError(`task ${task_id} is in '${t.stage}', before 'implementation', so no coding session is started. Work the stages in order: dispatch_analysis_task for '${t.stage}', record_stage_artifact, then transition_stage (list_valid_transitions shows what the policy allows). A general "approve all" or "auto approve" from the user does not skip stages.`);
  }
}
