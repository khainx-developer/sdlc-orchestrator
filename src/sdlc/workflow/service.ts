import { checkHooks, fireHooks } from "../../stores/hooks.js";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dataDir, normRoot } from "../../shared/paths.js";
import { branchName, teamDir, loadConfig, featureState, ciRequiredChecks } from "../../config/config.js";
import { requireFeature } from "./features.js";
import { evaluateChecks, ciFailureInstructions, redactCi, type CiCheckInput, type CiState } from "./ci-gate.js";
import { loadPolicy, policyVersion, type Policy } from "./policy.js";
import { SCHEMA } from "./schema.js";
import { WorkflowError, ConflictError } from "../../shared/errors.js";
import { recordHumanDecision, parseVerdict } from "../../stores/review-outcomes.js";
import { redactSecrets } from "../../config/redact.js";
import { Autonomy, AUTONOMOUS_PREFIX } from "./autonomy.js";
import { Candidates } from "./candidates.js";
import { PrFeedback } from "./pr-feedback.js";
import { Bugs, type TaskKind } from "./bug.js";
import { checkRequirement } from "./requirement-gate.js";
import { checkTestLevels, type TestLevel } from "../../shared/test-levels.js";
import { DbSchema } from "./db-schema.js";
import { readDispatchMeta, completedArtifact } from "../../stores/dispatch-store.js";
import { readVerifyState, evidenceDir } from "../../stores/verify-state.js";
import { extractAcceptanceCriteria } from "../../shared/criteria.js";
import { checkVerification } from "../../stores/verification-doc.js";
import { usageSummary } from "../../stores/usage.js";
import { budgetStatus } from "../../stores/budget.js";
import { routeFor, parseTriageAnalysis, type ComputedTriage, type TriageRules } from "./triage.js";
import { parseOpenQuestions, renderGuidance, applyAnswers, addOpenQuestion, type Answer, type OpenQuestion } from "./questions.js";

export interface Flags {
  files_affected: number;
  reversible: boolean;
  breaking: boolean;
  has_precedent: boolean;
  requirement_clarity: "high" | "low";
  computed?: ComputedTriage;
  estimated?: { files_affected: number; has_precedent: boolean };
}
const now = () => new Date().toISOString();
const j = (v: unknown) => (v === undefined ? null : JSON.stringify(v));
const p = (s: any) => (s ? JSON.parse(s) : null);

export { WorkflowError };

export function extractFindings(markdown: string): string {
  const lines = markdown.split(/\r?\n/);
  const start = lines.findIndex((l) => /^#{1,6}\s*Findings\b/i.test(l));
  if (start < 0) return markdown.trim();
  const level = /^#+/.exec(lines[start])![0].length;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) { const m = /^(#{1,6})\s/.exec(lines[i]); if (m && m[1].length <= level) { end = i; break; } }
  return lines.slice(start + 1, end).join("\n").trim() || markdown.trim();
}

const ARTIFACTS_DIR = "artifacts";
const artifactRel = (task_id: string, stage: string, version: number) => `${ARTIFACTS_DIR}/${task_id}/${stage}.v${version}.md`;
const artifactAbs = (rel: string) => join(dataDir(), rel);

export { normRoot };

export class Workflow {
  db: DatabaseSync;
  readonly autonomy: Autonomy;
  readonly candidates: Candidates;
  readonly prFeedback: PrFeedback;
  readonly bugs: Bugs;
  readonly dbSchema: DbSchema;
  private file: string;
  constructor(file = join(dataDir(), "workflow.db"), opts: { readOnly?: boolean } = {}) {
    this.file = file;
    if (opts.readOnly) {
      this.db = new DatabaseSync(file, { readOnly: true });
      this.db.exec("PRAGMA busy_timeout=3000; PRAGMA query_only=ON;");
      this.autonomy = new Autonomy(this);
      this.candidates = new Candidates(this, false);
      this.prFeedback = new PrFeedback(this);
      this.bugs = new Bugs(this);
      this.dbSchema = new DbSchema(this);
      return;
    }
    this.db = new DatabaseSync(file);
    this.db.exec("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;");
    this.db.exec(SCHEMA);
    this.migrateArtifactsToFiles();
    this.allowGithubSource();
    const taskCols = this.db.prepare("PRAGMA table_info(tasks)").all() as { name: string }[];
    if (!taskCols.some((c) => c.name === "base_branch")) this.db.exec("ALTER TABLE tasks ADD COLUMN base_branch TEXT");
    for (const [col, ddl] of [["autonomous", "INTEGER DEFAULT 0"], ["run_id", "TEXT"], ["parked_reason", "TEXT"], ["parked_at", "TEXT"], ["kind", "TEXT DEFAULT 'feature'"], ["hotfix", "INTEGER DEFAULT 0"], ["repro_dispatch_id", "TEXT"], ["repro_waived_reason", "TEXT"], ["root_cause", "TEXT"]] as const)
      if (!taskCols.some((c) => c.name === col)) this.db.exec(`ALTER TABLE tasks ADD COLUMN ${col} ${ddl}`);
    this.autonomy = new Autonomy(this);
    this.candidates = new Candidates(this);
    this.prFeedback = new PrFeedback(this);
    this.bugs = new Bugs(this);
    this.dbSchema = new DbSchema(this);
    for (const table of ["tasks", "search_fts"]) {
      const roots = this.db.prepare(`SELECT DISTINCT project_root AS r FROM ${table}`).all() as { r: string }[];
      for (const { r } of roots) if (r !== normRoot(r)) this.db.prepare(`UPDATE ${table} SET project_root=? WHERE project_root=?`).run(normRoot(r), r);
    }
  }
  private allowGithubSource() {
    const row = this.db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='tasks'").get() as { sql: string };
    const before = "('jira','adhoc')", after = "('jira','github','adhoc')";
    if (!row.sql.includes(before)) return;
    const rebuilt = row.sql.replace(before, after).replace(/^CREATE TABLE (IF NOT EXISTS )?"?tasks"?/i, "CREATE TABLE tasks_new");
    this.db.exec("PRAGMA foreign_keys=OFF");
    try {
      this.db.exec("BEGIN");
      this.db.exec(`${rebuilt}; INSERT INTO tasks_new SELECT * FROM tasks; DROP TABLE tasks; ALTER TABLE tasks_new RENAME TO tasks; CREATE INDEX IF NOT EXISTS idx_tasks_repo_stage ON tasks(project_root, stage)`);
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    } finally {
      this.db.exec("PRAGMA foreign_keys=ON");
    }
  }
  private migrateArtifactsToFiles() {
    const cols = this.db.prepare("PRAGMA table_info(stage_artifacts)").all() as { name: string }[];
    if (!cols.some((c) => c.name === "file")) this.db.exec("ALTER TABLE stage_artifacts ADD COLUMN file TEXT");
    const legacy = this.db.prepare("SELECT id, task_id, stage, version, content FROM stage_artifacts WHERE file IS NULL").all() as any[];
    for (const r of legacy) {
      const rel = artifactRel(r.task_id, r.stage, r.version);
      mkdirSync(dirname(artifactAbs(rel)), { recursive: true });
      writeFileSync(artifactAbs(rel), r.content); // file first: a crash here leaves the row intact and the next start retries
      this.db.prepare("UPDATE stage_artifacts SET file=?, content='' WHERE id=?").run(rel, r.id);
    }
  }

  policy(): Policy {
    return loadPolicy();
  }

  static isHeavy(f: Flags, rules?: TriageRules) {
    return routeFor(f, rules).heavy;
  }
  static isRisky(f: Flags) {
    return f.breaking || !f.reversible;
  }
  static branchFor(t: { task_id: string; project_root: string; linked_refs?: any }) {
    return branchName(t);
  }

  private row(task_id: string): any {
    const r = this.db.prepare("SELECT * FROM tasks WHERE task_id=?").get(task_id);
    if (!r) throw new WorkflowError(`unknown task_id '${task_id}'`);
    return r;
  }
  private shape(r: any) {
    const t = {
      task_id: r.task_id as string,
      project_root: r.project_root as string,
      parent_task_id: r.parent_task_id as string | null,
      title: r.title as string,
      description: r.description as string | null,
      source: r.source as string,
      stage: r.stage as string,
      stage_entered_at: r.stage_entered_at as string,
      flags: p(r.flags_json) as Flags,
      linked_refs: (p(r.linked_refs_json) ?? {}) as Record<string, any>,
      related_repos: (p(r.related_repos_json) ?? []) as string[],
      coordinated_release: !!r.coordinated_release,
      needs_attention: !!r.needs_attention,
      retry_count: r.retry_count as number,
      dispatch_id: r.dispatch_id as string | null,
      dispatch_status: r.dispatch_status as string | null,
      target_files: (p(r.target_files_json) ?? []) as string[],
      base_branch: (r.base_branch ?? null) as string | null,
      kind: ((r.kind as string | null) ?? "feature") as TaskKind,
      autonomous: !!r.autonomous,
      run_id: (r.run_id ?? null) as string | null,
      parked_reason: (r.parked_reason ?? null) as string | null,
      parked_at: (r.parked_at ?? null) as string | null,
      created_at: r.created_at as string,
      updated_at: r.updated_at as string,
    };
    let branch: string | null = null, branch_error: string | undefined;
    try { branch = Workflow.branchFor(t); } catch (e: any) { branch_error = e.message; }
    return { ...t, branch, ...(branch_error ? { branch_error } : {}) };
  }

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
    triage_dispatch_id?: string;
    kind?: TaskKind;
    hotfix?: boolean;
  }) {
    const pol = this.policy();
    const kind: TaskKind = a.kind ?? "feature";
    if (!["feature", "bug"].includes(kind)) throw new WorkflowError(`kind must be feature or bug`);
    if (a.hotfix && kind !== "bug") throw new WorkflowError("hotfix applies to a bug task: pass kind \"bug\"");
    if (a.hotfix) requireFeature(a.project_root, "ci_gate"); // a hotfix never skips the CI gate, so the gate must exist for the repo
    if (a.parent_task_id) {
      this.row(a.parent_task_id);
      const hasBreakdown = this.db.prepare("SELECT 1 FROM stage_artifacts WHERE task_id=? AND stage='breakdown'").get(a.parent_task_id);
      if (hasBreakdown && !this.isApproved(a.parent_task_id, "breakdown"))
        throw new WorkflowError(`the breakdown of ${a.parent_task_id} has not been approved: show the parts to the human and call approve_stage(task_id, "breakdown", <name>) when they agree (a revised breakdown needs approving again)`);
    }
    let inherit: { run_id: string } | null = null;
    if (a.parent_task_id) {
      const parent = this.shape(this.row(a.parent_task_id));
      if (parent.autonomous && parent.run_id) {
        const kids = this.listChildren(a.parent_task_id).length;
        if (kids >= pol.autonomy.max_children)
          throw new WorkflowError(`${a.parent_task_id} already has ${kids} children, the most an autonomous run may create (policy.autonomy.max_children); park the parent for a human`);
        inherit = { run_id: parent.run_id };
      }
    }
    let flags = a.flags;
    if (a.triage_dispatch_id) {
      const c = this.computedTriage(a.triage_dispatch_id, a.project_root);
      flags = { ...a.flags, files_affected: c.files_affected, has_precedent: c.has_precedent, computed: c, estimated: { files_affected: a.flags.files_affected, has_precedent: a.flags.has_precedent } };
    }
    const route = routeFor(flags, pol.triage);
    const heavy = route.heavy;
    const stage = heavy && !a.hotfix ? pol.heavy_start_stage : pol.light_start_stage;
    const id = `task_${randomUUID().slice(0, 8)}`;
    const t = now();
    this.db
      .prepare(
        `INSERT INTO tasks (task_id,project_root,parent_task_id,title,description,source,stage,stage_entered_at,
      flags_json,linked_refs_json,related_repos_json,coordinated_release,base_branch,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
      )
      .run(
        id, normRoot(a.project_root), a.parent_task_id ?? null, a.title, a.description ?? null, a.source, stage, t,
        j(flags), j(a.linked_refs ?? {}), j(a.related_repos ?? []), a.coordinated_release ? 1 : 0, a.base_branch?.trim() || this.currentBase(a.project_root), t, t
      );
    this.db
      .prepare("INSERT INTO transitions (task_id,from_stage,to_stage,reason,policy_version,created_at) VALUES (?,?,?,?,?,?)")
      .run(id, null, stage, `triage: ${heavy ? "heavy" : "light"} pipeline${heavy ? ` (${route.reasons.join(", ")})` : ""}${flags.computed ? `; repo analysis ${flags.computed.files_affected} files, precedent ${flags.computed.has_precedent ? "yes" : "no"}, text guess ${flags.estimated!.files_affected} files, precedent ${flags.estimated!.has_precedent ? "yes" : "no"}` : ""}`, policyVersion(pol), t);
    if (kind === "bug") this.db.prepare("UPDATE tasks SET kind='bug', hotfix=? WHERE task_id=?").run(a.hotfix ? 1 : 0, id);
    if (inherit) this.autonomy.enroll(id, inherit.run_id);
    if (flags.computed) this.logTriage(id, flags, heavy);
    return this.getTask(id);
  }

  private computedTriage(dispatch_id: string, project_root: string): ComputedTriage {
    let m;
    try { m = readDispatchMeta(dispatch_id); } catch { throw new WorkflowError(`unknown triage dispatch '${dispatch_id}'`); }
    if (m.kind !== "analysis") throw new WorkflowError(`dispatch ${dispatch_id} is a ${m.kind} dispatch, not a triage analysis`);
    if (normRoot(m.project_root) !== normRoot(project_root)) throw new WorkflowError(`dispatch ${dispatch_id} analysed ${m.project_root}, not ${project_root}`);
    if (m.status !== "completed") throw new WorkflowError(`triage dispatch ${dispatch_id} is ${m.status}${m.error ? `: ${m.error}` : ""}; create the task without triage_dispatch_id to use the text estimate`);
    const parsed = parseTriageAnalysis(m.artifact ?? "");
    if (!parsed) throw new WorkflowError(`triage dispatch ${dispatch_id} has no readable "files_affected: N" and "has_precedent: yes|no" lines; create the task without triage_dispatch_id to use the text estimate`);
    return { ...parsed, dispatch_id };
  }

  private logTriage(task_id: string, f: Flags, heavy: boolean) {
    try {
      writeFileSync(join(dataDir(), "triage-log.jsonl"), JSON.stringify({ at: now(), task_id, estimated: f.estimated, computed: f.computed, route: heavy ? "heavy" : "light" }) + "\n", { flag: "a" });
    } catch { /* a log that cannot be written must not block task creation */ }
  }

  private currentBase(project_root: string): string | null {
    let current: string;
    try { current = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: project_root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); }
    catch { return null; }
    if (!current || current === "HEAD") return null;
    const other = this.listPending(project_root).find((t) => t.branch === current);
    return other ? other.base_branch : current;
  }

  setBase(task_id: string, base_branch: string) {
    this.row(task_id);
    const b = base_branch.trim();
    if (!b || /[\s~^:?*[\]\\]|\.\.|^-/.test(b)) throw new WorkflowError(`'${base_branch}' is not a valid branch name`);
    this.db.prepare("UPDATE tasks SET base_branch=?, updated_at=? WHERE task_id=?").run(b, now(), task_id);
    return this.getTask(task_id);
  }

  requireImplementationStage(task_id: string): void {
    const t = this.shape(this.row(task_id));
    const stages = this.policy().stages;
    const at = stages.indexOf(t.stage);
    const implementation = stages.indexOf("implementation");
    if (at < 0 || implementation < 0 || at >= implementation) return;
    throw new WorkflowError(`task ${task_id} is in '${t.stage}', before 'implementation', so no coding session is started. Work the stages in order: dispatch_analysis_task for '${t.stage}', record_stage_artifact, then transition_stage (list_valid_transitions shows what the policy allows). A general "approve all" or "auto approve" from the user does not skip stages.`);
  }

  getTask(task_id: string) {
    const t = this.shape(this.row(task_id));
    const children = this.listChildren(task_id);
    const last = this.db.prepare("SELECT * FROM edge_cases WHERE task_id=? ORDER BY id DESC LIMIT 1").get(task_id);
    const history = this.db
      .prepare("SELECT from_stage,to_stage,reason,policy_version,created_at FROM transitions WHERE task_id=? ORDER BY id")
      .all(task_id);
    const artifacts = (this.db
      .prepare("SELECT stage, MAX(version) AS latest_version FROM stage_artifacts WHERE task_id=? GROUP BY stage")
      .all(task_id) as { stage: string; latest_version: number }[])
      .map((a) => ({ ...a, path: artifactAbs(artifactRel(task_id, a.stage, a.latest_version)) }));
    const changes = this.listChanges(task_id);
    return { ...t, children, last_edge_case: last ?? null, history, artifacts, changes: changes.length ? changes : undefined,
      changes_note: changes.length ? "These change requests were made after the documents were written and supersede them where they conflict. Pass them to coding and review sessions." : undefined };
  }

  findTask(ref: string) {
    const byId = this.db.prepare("SELECT task_id FROM tasks WHERE task_id=?").get(ref) as any;
    if (byId) return this.getTask(byId.task_id);
    const issue = /^#(\d+)$/.exec(ref.trim())?.[1] ?? "";
    const rows = this.db
      .prepare(
        `SELECT task_id FROM tasks WHERE json_extract(linked_refs_json,'$.jira_key')=? OR CAST(json_extract(linked_refs_json,'$.pr_number') AS TEXT)=? OR CAST(json_extract(linked_refs_json,'$.github_issue') AS TEXT)=? ORDER BY created_at DESC`
      )
      .all(ref, ref, issue) as any[];
    if (!rows.length) throw new WorkflowError(`no task matches '${ref}'`);
    return this.getTask(rows[0].task_id);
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

  listPending(project_root: string) {
    const term = this.policy().terminal_stages;
    const rows = this.db.prepare("SELECT * FROM tasks WHERE project_root=? ORDER BY created_at").all(normRoot(project_root)) as any[];
    return rows.filter((r) => !term.includes(r.stage)).map((r) => this.shape(r));
  }
  listChildren(task_id: string) {
    return (this.db.prepare("SELECT * FROM tasks WHERE parent_task_id=? ORDER BY created_at").all(task_id) as any[]).map((r) => {
      const s = this.shape(r);
      return { task_id: s.task_id, title: s.title, stage: s.stage, needs_attention: s.needs_attention, project_root: s.project_root };
    });
  }

  private requiredGate(t: ReturnType<Workflow["shape"]>, stage: string, pol: Policy) {
    const g = pol.requires_human_approval.find((x) => x.stage === stage);
    if (!g) return null;
    if (g.when === "risky" && !Workflow.isRisky(t.flags)) return null;
    return g;
  }
  requirementGate(task_id: string): { state: "passed" | "waived" | "failed" | "no_document"; version?: number; criteria?: string[]; problems: string[]; open_questions?: { id: string; question: string }[]; waived_reason?: string } {
    this.row(task_id);
    const latest = this.db.prepare("SELECT MAX(version) AS v FROM stage_artifacts WHERE task_id=? AND stage='requirement'").get(task_id) as { v: number | null };
    if (!latest.v) return { state: "no_document", problems: [] };
    const doc = this.getArtifact(task_id, "requirement", latest.v);
    const c = checkRequirement(doc.content);
    const base = { version: latest.v, criteria: c.criteria, open_questions: c.open_questions.map((q) => ({ id: q.id, question: q.question })) };
    if (c.ok) return { state: "passed", ...base, problems: [] };
    const w = this.waiverFor(task_id, "requirement", latest.v);
    if (w) return { state: "waived", ...base, problems: c.problems, waived_reason: w.reason };
    return { state: "failed", ...base, problems: c.problems };
  }

  private waiverFor(task_id: string, gate: string, version: number) {
    return this.db.prepare("SELECT reason FROM gate_waivers WHERE task_id=? AND gate=? AND version=? ORDER BY id DESC LIMIT 1").get(task_id, gate, version) as { reason: string } | undefined;
  }

  testLevelsGate(task_id: string): { state: "off" | "no_document" | "passed" | "waived" | "failed"; version?: number; coverage?: Record<string, TestLevel[]>; problems: string[]; waived_reason?: string } {
    const t = this.shape(this.row(task_id));
    if (!featureState(t.project_root, "test_levels").on) return { state: "off", problems: [] };
    const latest = this.db.prepare("SELECT MAX(version) AS v FROM stage_artifacts WHERE task_id=? AND stage='plan'").get(task_id) as { v: number | null };
    if (!latest.v) return { state: "no_document", problems: [] };
    const hasReq = this.db.prepare("SELECT 1 FROM stage_artifacts WHERE task_id=? AND stage='requirement'").get(task_id);
    const c = checkTestLevels(this.getArtifact(task_id, "plan", latest.v).content, hasReq ? this.getArtifact(task_id, "requirement").content : null);
    if (c.ok) return { state: "passed", version: latest.v, coverage: c.coverage, problems: [] };
    const w = this.waiverFor(task_id, "test_levels", latest.v);
    return w ? { state: "waived", version: latest.v, coverage: c.coverage, problems: c.problems, waived_reason: w.reason } : { state: "failed", version: latest.v, coverage: c.coverage, problems: c.problems };
  }

  waiveTestLevelsGate(task_id: string, reason: string) {
    const t = this.shape(this.row(task_id));
    requireFeature(t.project_root, "test_levels");
    if (t.autonomous) throw new WorkflowError("an autonomous run never waives the test levels gate: park the task for the human instead");
    const g = this.testLevelsGate(task_id);
    if (g.state === "no_document") throw new WorkflowError(`task ${task_id} has no plan to waive the gate for`);
    if (g.state === "passed") throw new WorkflowError("the plan passes the test levels gate; there is nothing to waive");
    const why = redactSecrets(reason ?? "").text.replace(/\s+/g, " ").trim();
    if (why.length < 10) throw new WorkflowError("give the human's reason for waiving the test levels gate (at least a short sentence); it is logged");
    this.db.prepare("INSERT INTO gate_waivers (task_id,gate,version,reason,created_at) VALUES (?,?,?,?,?)").run(task_id, "test_levels", g.version!, why.slice(0, 500), now());
    return { gate: this.testLevelsGate(task_id), message: "Waived for this version of the plan. A revised plan is checked again." };
  }

  waiveRequirementGate(task_id: string, reason: string) {
    const t = this.shape(this.row(task_id));
    if (t.autonomous) throw new WorkflowError("an autonomous run never waives the requirement gate: park the task for the human instead");
    const g = this.requirementGate(task_id);
    if (g.state === "no_document") throw new WorkflowError(`task ${task_id} has no requirement document to waive the gate for`);
    if (g.state === "passed") throw new WorkflowError("the requirement passes the gate; there is nothing to waive");
    const why = redactSecrets(reason ?? "").text.replace(/\s+/g, " ").trim();
    if (why.length < 10) throw new WorkflowError("give the human's reason for waiving the requirement gate (at least a short sentence); it is logged");
    this.db.prepare("INSERT INTO gate_waivers (task_id,gate,version,reason,created_at) VALUES (?,?,?,?,?)").run(task_id, "requirement", g.version!, why.slice(0, 500), now());
    return { gate: this.requirementGate(task_id), message: "Waived for this version of the requirement. A revised requirement is checked again." };
  }

  private isApproved(task_id: string, stage: string) {
    const a = this.db
      .prepare("SELECT created_at FROM approvals WHERE task_id=? AND stage=? ORDER BY id DESC LIMIT 1")
      .get(task_id, stage) as any;
    if (!a) return false;
    const art = this.db.prepare("SELECT MAX(created_at) AS c FROM stage_artifacts WHERE task_id=? AND stage=?").get(task_id, stage) as any;
    return !art?.c || a.created_at >= art.c; // a revised artifact invalidates an older approval
  }

  validTransitions(task_id: string) {
    const t = this.shape(this.row(task_id));
    const pol = this.policy();
    return (pol.transitions[t.stage] ?? []).map((to) => {
      const blocked = this.blockReason(t, to, pol);
      return blocked ? { stage: to, allowed: false, blocked_by: blocked } : { stage: to, allowed: true };
    });
  }

  private blockReason(t: ReturnType<Workflow["shape"]>, to: string, pol: Policy): string | null {
    if (!(pol.transitions[t.stage] ?? []).includes(to)) return `policy does not allow ${t.stage} -> ${to}`;
    if (to === "verification" && t.autonomous) return "verify is not available in autopilot: an autonomous task never enters the verification stage";
    const idx = (s: string) => pol.stages.indexOf(s);
    const forward = idx(to) > idx(t.stage);
    if (forward && to !== "cancelled" && this.requiredGate(t, t.stage, pol) && !this.isApproved(t.task_id, t.stage))
      return `stage '${t.stage}' requires human approval (approve_stage) before leaving it`;
    if (to === "implementation" && Workflow.isHeavy(t.flags, pol.triage)) {
      for (const s of pol.heavy_pipeline) {
        const has = this.db.prepare("SELECT 1 FROM stage_artifacts WHERE task_id=? AND stage=?").get(t.task_id, s);
        if (!has) return `heavy task: '${s}' artifact missing (heavy pipeline: ${pol.heavy_pipeline.join(" -> ")})`;
      }
    }
    if (t.stage === "test" && to === "implementation" && t.retry_count >= pol.max_test_retries)
      return `max_test_retries (${pol.max_test_retries}) reached; transition to 'review' with needs_attention=true instead`;
    if (t.dispatch_status === "in-flight" && to !== "cancelled") return `dispatch ${t.dispatch_id} is still in-flight`;
    if (t.stage === "requirement" && forward && to !== "cancelled") {
      const g = this.requirementGate(t.task_id);
      if (g.state === "failed")
        return `requirement quality gate: ${g.problems.join("; ")}. Answer the open questions or revise the requirement (answer_open_questions, or dispatch the requirement again with the feedback); only if the human says so, waive_requirement_gate${t.autonomous ? ". In an autonomous run park the task instead" : ""}`;
    }
    if (t.stage === "plan" && to === "implementation") {
      const g = this.testLevelsGate(t.task_id);
      if (g.state === "failed")
        return `test levels gate (test_levels is on): ${g.problems.join("; ")}. Revise the plan's Test Plan (dispatch the plan again with this as feedback); only if the human says so, waive_test_levels_gate${t.autonomous ? ". In an autonomous run park the task instead" : ""}`;
    }
    const bug = t.kind === "bug" ? this.bugs.view(t.task_id) : null;
    if (bug && t.stage === "implementation" && to === "test" && bug.reproduction === "missing")
      return "bug task: no reproduction yet. Write the failing test, run it red and call record_bug_reproduction; or, only if the human says it cannot be reproduced, record_cannot_reproduce";
    if (bug?.hotfix && t.stage === "review" && to === "done") {
      if (!featureState(t.project_root, "ci_gate").on) return "hotfix: ci_gate is off for this repo, and a hotfix never skips the CI gate";
      const last = this.db.prepare("SELECT verdict FROM review_cycles WHERE task_id=? ORDER BY id DESC LIMIT 1").get(t.task_id) as { verdict: string } | undefined;
      if (last?.verdict !== "approve") return `hotfix: the independent AI review has not approved the change (${last ? `last verdict: ${last.verdict}` : "no review yet"}). Run dispatch_review_task and handle_review_result; a hotfix never skips the review`;
    }
    if (t.stage === "review" && to === "done" && featureState(t.project_root, "ci_gate").on) {
      const ci = this.ciStatus(t.task_id);
      if (ci.gate !== "passed" && ci.gate !== "waived")
        return `ci_gate is on: the PR's required checks have not passed (${ci.gate === "none" ? "no CI result reported yet for this review" : `last result: ${ci.gate}`}). Read the PR's checks and call handle_ci_result; or, only if the human says so, waive_ci_gate`;
    }
    if (t.stage === "review" && to === "done" && featureState(t.project_root, "pr_feedback").on) {
      const b = this.prFeedback.blocker(t.task_id);
      if (b) return b;
    }
    if (t.stage === "review" && to === "done" && t.parent_task_id) {
      const parent = this.shape(this.row(t.parent_task_id));
      if (parent.coordinated_release) {
        const waiting = this.listChildren(parent.task_id).filter(
          (c) => c.task_id !== t.task_id && c.stage !== "review" && c.stage !== "done"
        );
        if (waiting.length) return `coordinated release: waiting on sibling(s) ${waiting.map((c) => c.task_id).join(", ")} to reach review`;
      }
    }
    return null;
  }

  transition(task_id: string, next: string, reason: string, needs_attention = false, automatic = false) {
    const t = this.shape(this.row(task_id));
    const pol = this.policy();
    const blocked = this.blockReason(t, next, pol);
    if (blocked) throw new WorkflowError(blocked);
    if (next !== "cancelled") checkHooks("pre_transition", { project_root: t.project_root, task_id, stage: next, from_stage: t.stage, to_stage: next, reason });
    const ts = now();
    const retry = t.stage === "test" && next === "implementation" ? t.retry_count + 1 : t.retry_count;
    this.db
      .prepare("UPDATE tasks SET stage=?, stage_entered_at=?, retry_count=?, needs_attention=?, updated_at=? WHERE task_id=?")
      .run(next, ts, retry, needs_attention || t.needs_attention ? 1 : 0, ts, task_id);
    this.db
      .prepare("INSERT INTO transitions (task_id,from_stage,to_stage,reason,policy_version,created_at) VALUES (?,?,?,?,?,?)")
      .run(task_id, t.stage, next, reason, policyVersion(pol), ts);
    if (!automatic && t.stage === "review" && (next === "implementation" || next === "done")) recordHumanDecision(task_id, next === "done" ? "done" : "sent_back", reason);
    const hookCtx = { project_root: t.project_root, task_id, stage: next, from_stage: t.stage, to_stage: next, reason, needs_attention: needs_attention || !!t.needs_attention };
    void fireHooks("stage_entered", hookCtx);
    if (next === "done") void fireHooks("task_done", hookCtx);
    if (needs_attention && !t.needs_attention) void fireHooks("needs_attention", hookCtx);
    return this.getTask(task_id);
  }

  handleReviewResult(task_id: string, review_dispatch_id: string) {
    const t = this.shape(this.row(task_id));
    const pol = this.policy();
    if (t.stage !== "review") throw new WorkflowError(`handle_review_result applies to a task in 'review'; task is in '${t.stage}'`);
    if (t.dispatch_status === "in-flight") throw new WorkflowError(`dispatch ${t.dispatch_id} is still in-flight`);
    if (this.db.prepare("SELECT 1 FROM review_cycles WHERE task_id=? AND review_dispatch_id=?").get(task_id, review_dispatch_id))
      throw new WorkflowError(`review ${review_dispatch_id} was already handled for this task`);
    const m = readDispatchMeta(review_dispatch_id);
    if (m.task_id !== task_id) throw new WorkflowError(`dispatch ${review_dispatch_id} belongs to task ${m.task_id}, not ${task_id}`);
    if (m.kind !== "analysis") throw new WorkflowError(`dispatch ${review_dispatch_id} is a ${m.kind} dispatch, not a review`);
    if (m.status !== "completed") return { action: "review_failed" as const, task: this.getTask(task_id), message: `review ${review_dispatch_id} is ${m.status}${m.error ? `: ${m.error}` : ""}; no verdict to act on. Start the review again or ask the human.` };
    const doc = m.artifact ?? m.output;
    const verdict = parseVerdict(doc);
    if (!verdict) return { action: "no_verdict" as const, task: this.getTask(task_id), message: `review ${review_dispatch_id} printed no Verdict; show it to the human instead of retrying.` };
    const findings = extractFindings(doc ?? "");
    const record = (action: string) =>
      this.db.prepare("INSERT INTO review_cycles (task_id,review_dispatch_id,verdict,findings,action,created_at) VALUES (?,?,?,?,?,?)").run(task_id, review_dispatch_id, verdict, findings, action, now());
    if (verdict === "approve") {
      record("clean");
      return { action: "clean" as const, task: this.getTask(task_id), message: "The review approved the change. Show it to the human; they say when it is done." };
    }
    const used = (this.db.prepare("SELECT COUNT(*) AS n FROM review_cycles WHERE task_id=? AND action='retry_coding'").get(task_id) as any).n as number;
    if (used < pol.review_retry_limit) {
      record("retry_coding");
      const history = this.reviewHistory(task_id);
      const instructions = [
        `An independent code review of your change on this branch asked for changes (automatic fix ${used + 1} of ${pol.review_retry_limit}). Fix every finding below, keep to the plan's scope, and do not weaken or delete tests to make them pass.`,
        "", "REVIEW FINDINGS TO FIX:", findings,
        ...(history.length > 1 ? ["", "EARLIER REVIEW FINDINGS (already sent back once; make sure they stay fixed):", ...history.slice(0, -1).map((h) => `Review ${h.cycle}:\n${h.findings}`)] : []),
      ].join("\n");
      this.transition(task_id, "implementation", `review_retry ${used + 1}/${pol.review_retry_limit}: changes-requested by ${review_dispatch_id}`, false, true);
      return { action: "retry_coding" as const, task: this.getTask(task_id), retries_used: used + 1, retry_limit: pol.review_retry_limit, coding_instructions: instructions,
        message: `Changes requested: task sent back to implementation (automatic fix ${used + 1} of ${pol.review_retry_limit}). Start dispatch_coding_task with coding_instructions, then run_tests, then review again.` };
    }
    record("parked");
    const history = this.reviewHistory(task_id);
    const summary = `review_retry_limit (${pol.review_retry_limit}) reached: ${history.length} AI review(s) all asked for changes`;
    const full = history.map((h) => `Review ${h.cycle} (${h.review_dispatch_id}, ${h.verdict}, ${h.created_at}):\n${h.findings}`).join("\n\n");
    if (t.autonomous) this.autonomy.park(task_id, summary, "The review keeps finding problems. Fix by hand, change the plan, or accept as is?", undefined);
    else this.db.prepare("UPDATE tasks SET needs_attention=1, updated_at=? WHERE task_id=?").run(now(), task_id);
    return { action: "parked" as const, task: this.getTask(task_id), retries_used: used, retry_limit: pol.review_retry_limit, review_history: history,
      message: `${summary}. The task stays in review for a human.\n\n${full}` };
  }

  handleCiResult(task_id: string, a: { pr_number: number; head_sha?: string; checks: CiCheckInput[] }) {
    const t = this.shape(this.row(task_id));
    requireFeature(t.project_root, "ci_gate");
    const pol = this.policy();
    if (t.stage !== "review") throw new WorkflowError(`handle_ci_result applies to a task in 'review'; task is in '${t.stage}'`);
    if (t.dispatch_status === "in-flight") throw new WorkflowError(`dispatch ${t.dispatch_id} is still in-flight`);
    const ev = evaluateChecks(a.checks, ciRequiredChecks(t.project_root));
    const names = (v: string) => ev.counted.filter((c) => c.verdict === v).map((c) => redactCi(t.project_root, c.name));
    const summary = { counted: ev.counted.length, ignored: ev.ignored.map((c) => redactCi(t.project_root, c.name)), failing: names("fail"), pending: names("pending").concat(names("unknown")) };
    const record = (action: string) =>
      this.db.prepare("INSERT INTO ci_cycles (task_id,pr_number,head_sha,state,failing,action,created_at) VALUES (?,?,?,?,?,?,?)")
        .run(task_id, a.pr_number, a.head_sha ?? null, ev.state, JSON.stringify(summary.failing), action, now());
    const base = { task: this.getTask(task_id), ci_state: ev.state as CiState, ...summary };
    if (ev.state === "pending")
      return { action: "pending" as const, ...base, message: `CI is still running (${summary.pending.join(", ")}${ev.unknown_states.length ? `; unrecognised state(s): ${ev.unknown_states.join(", ")}, treated as pending` : ""}). Nothing is stored. Check again when the human asks or the session resumes; do not poll in a loop.` };
    if (ev.state === "no_checks" || ev.state === "no_required_checks") {
      record("not_passed");
      return { action: "not_passed" as const, ...base, message: ev.state === "no_checks"
        ? "The PR has no checks at all. That is not a pass. Tell the human; they can add CI to the repo, or waive the gate on their say-so (waive_ci_gate)."
        : `The PR has checks, but none is required on the base branch and none is listed in ci_required_checks. That is not a pass. Ask the human to list the checks that count: sdlc-orchestrator config set ci_required_checks "<name>,<name>" --repo <path>. Checks seen (not counted): ${summary.ignored.join(", ") || "none"}.` };
    }
    if (ev.state === "passed") {
      record("passed");
      return { action: "passed" as const, ...base, message: "All required checks passed. Show the human the result; the task may now be marked done. The human merges the PR: never merge or push." };
    }
    const used = (this.db.prepare("SELECT COUNT(*) AS n FROM ci_cycles WHERE task_id=? AND action='retry_coding'").get(task_id) as any).n as number;
    if (used < pol.ci_retry_limit) {
      const instructions = ciFailureInstructions(t.project_root, ev, used, pol.ci_retry_limit, a.pr_number);
      this.transition(task_id, "implementation", `ci_retry ${used + 1}/${pol.ci_retry_limit}: required check(s) failed: ${summary.failing.join(", ")}`, false, true);
      record("retry_coding");
      return { action: "retry_coding" as const, ...base, task: this.getTask(task_id), retries_used: used + 1, retry_limit: pol.ci_retry_limit, coding_instructions: instructions,
        message: `Required CI check(s) failed: task sent back to implementation (automatic fix ${used + 1} of ${pol.ci_retry_limit}). Start dispatch_coding_task with coding_instructions, push, run_tests, then review and read the checks again.` };
    }
    record("parked");
    const why = `ci_retry_limit (${pol.ci_retry_limit}) reached: required check(s) still failing: ${summary.failing.join(", ")}`;
    if (t.autonomous) this.autonomy.park(task_id, why, "CI keeps failing on this PR. Fix by hand, change the plan, or waive the gate?", undefined);
    else this.db.prepare("UPDATE tasks SET needs_attention=1, updated_at=? WHERE task_id=?").run(now(), task_id);
    return { action: "parked" as const, ...base, task: this.getTask(task_id), retries_used: used, retry_limit: pol.ci_retry_limit, ci_history: this.ciHistory(task_id), message: `${why}. The task stays in review for a human. A flaky or environment failure may be re-run in CI; then call handle_ci_result again.` };
  }

  waiveCiGate(task_id: string, reason: string) {
    const t = this.shape(this.row(task_id));
    requireFeature(t.project_root, "ci_gate");
    if (t.stage !== "review") throw new WorkflowError(`waive_ci_gate applies to a task in 'review'; task is in '${t.stage}'`);
    if (t.autonomous) throw new WorkflowError("an autonomous run never waives the CI gate: park the task for the human instead");
    if (reason.trim().length < 3) throw new WorkflowError("reason is empty: say why the gate is waived");
    this.db.prepare("INSERT INTO ci_cycles (task_id,pr_number,head_sha,state,failing,action,created_at) VALUES (?,?,?,?,?,?,?)")
      .run(task_id, Number(t.linked_refs.pr_number) || 0, null, "waived", JSON.stringify([redactCi(t.project_root, reason.trim())]), "waived", now());
    return { action: "waived" as const, task: this.getTask(task_id), message: "CI gate waived for this review; the task may be marked done. This is logged with your reason." };
  }

  ciHistory(task_id: string) {
    const rows = this.db.prepare("SELECT pr_number, head_sha, state, failing, action, created_at FROM ci_cycles WHERE task_id=? ORDER BY id").all(task_id) as any[];
    return rows.map((r, i) => ({ cycle: i + 1, ...r, failing: JSON.parse(r.failing) as string[] }));
  }

  ciStatus(task_id: string): { gate: "none" | "passed" | "waived" | CiState | "parked" | "retry_coding"; cycles: number } {
    const t = this.row(task_id);
    const rows = this.ciHistory(task_id);
    const last = [...rows].reverse().find((r) => r.created_at >= t.stage_entered_at);
    if (!last) return { gate: "none", cycles: rows.length };
    const gate = last.action === "waived" ? "waived" : last.action === "passed" ? "passed" : last.action === "not_passed" ? last.state : last.action;
    return { gate: gate as any, cycles: rows.length };
  }

  reviewHistory(task_id: string) {
    const rows = this.db.prepare("SELECT review_dispatch_id, verdict, findings, action, created_at FROM review_cycles WHERE task_id=? ORDER BY id").all(task_id) as any[];
    return rows.map((r, i) => ({ cycle: i + 1, ...r })) as { cycle: number; review_dispatch_id: string; verdict: string; findings: string; action: string; created_at: string }[];
  }

  reportSpecWrong(task_id: string, issue: string, return_to: string, evidence?: string) {
    const t = this.shape(this.row(task_id));
    const pol = this.policy();
    if (!issue.trim()) throw new WorkflowError("issue is empty: say what is wrong and where");
    if (t.stage !== "implementation" && t.stage !== "test") throw new WorkflowError(`report_spec_wrong applies while implementing or testing; task is in '${t.stage}'`);
    if (!pol.spec_wrong_return_to.includes(return_to)) throw new WorkflowError(`policy does not allow returning to '${return_to}' (allowed: ${pol.spec_wrong_return_to.join(", ")})`);
    if (t.dispatch_status === "in-flight") throw new WorkflowError(`dispatch ${t.dispatch_id} is still in-flight`);
    const prior = (this.db.prepare("SELECT COUNT(*) AS n FROM transitions WHERE task_id=? AND reason LIKE 'spec_wrong:%'").get(task_id) as any).n as number;
    if (prior >= pol.max_spec_wrong_returns)
      throw new WorkflowError(`this task was already sent back ${prior} time(s) (max_spec_wrong_returns=${pol.max_spec_wrong_returns}); stop and ask the human how to proceed (mark needs_attention, revise the spec by hand, or cancel)`);

    const detail = evidence?.trim() ? `${issue.trim()} Evidence: ${evidence.trim()}` : issue.trim();
    this.recordEdgeCase(task_id, `Spec proven wrong during ${t.stage}: ${issue.trim()}`, `Sent back to '${return_to}'`, `A ${t.stage} session reported that the ${return_to} cannot be implemented as written. ${evidence?.trim() ?? ""}`.trim());

    let question: { id: string; version: number; path: string } | null = null;
    const has = this.db.prepare("SELECT 1 FROM stage_artifacts WHERE task_id=? AND stage=?").get(task_id, return_to);
    if (has) {
      const a = this.getArtifact(task_id, return_to);
      const r = addOpenQuestion(a.content, `[Raised during ${t.stage}] ${detail}`, `The ${t.stage} session found this ${return_to} cannot be implemented as written; it needs a decision or a revised ${return_to}.`);
      const rec = this.recordArtifact(task_id, return_to, r.markdown, [{ stage: return_to, version: a.version }], undefined, "spec-wrong-handoff");
      question = { id: r.id, version: rec.version, path: rec.path };
    }

    const ts = now();
    this.db.prepare("UPDATE tasks SET stage=?, stage_entered_at=?, updated_at=? WHERE task_id=?").run(return_to, ts, ts, task_id);
    this.db.prepare("INSERT INTO transitions (task_id,from_stage,to_stage,reason,policy_version,created_at) VALUES (?,?,?,?,?,?)")
      .run(task_id, t.stage, return_to, `spec_wrong: ${issue.trim().slice(0, 300)}`, policyVersion(pol), ts);

    const display = [
      `Task ${task_id} sent back to ${return_to}: the ${t.stage} work found the ${return_to} cannot be implemented as written.`,
      "", `Issue: ${detail}`,
      question ? `Recorded as ${question.id} in ${return_to} v${question.version} (${question.path}).` : `There is no ${return_to} document yet, so pass the issue to the ${return_to} stage as input.`,
      "", "Options:",
      `1. answer ${question?.id ?? "the question"}   tell me the decision, I record it; or revise the ${return_to} if the answer changes the approach`,
      `2. show full text   print the ${return_to} document`,
      `3. check the code so far   the branch keeps the partial work; tell me whether to keep or discard it`,
      `4. cancel task   stop here, keeping history`,
    ].join(String.fromCharCode(10));
    return { task: this.getTask(task_id), returned_to: return_to, question_id: question?.id ?? null, display };
  }

  recordArtifact(task_id: string, stage: string, content: string, input_refs?: object[], skill_version?: string, platform?: string) {
    if (stage === "verification") throw new WorkflowError("the verification stage is recorded only from a completed verify dispatch (record_stage_artifact with its dispatch_id)");
    return this.storeArtifact(task_id, stage, content, input_refs, skill_version, platform);
  }

  verifyContext(task_id: string): { criteria: string[]; requirement_version: number; autonomous: boolean } {
    const t = this.shape(this.row(task_id));
    const none = new WorkflowError("no requirement with acceptance criteria for this task");
    const latest = this.db.prepare("SELECT MAX(version) AS v FROM stage_artifacts WHERE task_id=? AND stage='requirement'").get(task_id) as { v: number | null };
    if (!latest.v) throw none;
    const criteria = extractAcceptanceCriteria(this.getArtifact(task_id, "requirement", latest.v).content);
    if (!criteria.length) throw none;
    return { criteria, requirement_version: latest.v, autonomous: t.autonomous };
  }

  recordVerification(task_id: string, dispatch_id: string) {
    this.row(task_id);
    let src: ReturnType<typeof completedArtifact>;
    try { src = completedArtifact(task_id, dispatch_id, "verification"); } catch (e: any) { throw new WorkflowError(e.message); }
    const ctx = this.verifyContext(task_id);
    const meta = readDispatchMeta(dispatch_id);
    const root = meta.verify?.evidence_dir ?? evidenceDir(task_id, dispatch_id);
    const check = checkVerification(src.content, ctx.criteria, root, readVerifyState(dispatch_id)?.handovers ?? []);
    if (!check.ok) throw new WorkflowError(`verification document invalid: ${check.problems.join("; ")}`);
    return this.storeArtifact(task_id, "verification", check.rebuilt!, [{ stage: "requirement", version: ctx.requirement_version }], src.skill_version, src.platform);
  }

  private storeArtifact(task_id: string, stage: string, content: string, input_refs?: object[], skill_version?: string, platform?: string) {
    const t = this.shape(this.row(task_id));
    if (stage !== "breakdown" && !this.policy().stages.includes(stage)) throw new WorkflowError(`unknown stage '${stage}'`);
    const v =
      ((this.db.prepare("SELECT MAX(version) AS v FROM stage_artifacts WHERE task_id=? AND stage=?").get(task_id, stage) as any).v ?? 0) + 1;
    const rel = artifactRel(task_id, stage, v);
    mkdirSync(dirname(artifactAbs(rel)), { recursive: true });
    writeFileSync(artifactAbs(rel), content);
    this.db
      .prepare(
        "INSERT INTO stage_artifacts (task_id,stage,version,content,file,input_refs_json,skill_version,platform,created_at) VALUES (?,?,?,'',?,?,?,?,?)" // content stays '': databases created before artifacts were files still declare it NOT NULL
      )
      .run(task_id, stage, v, rel, j(input_refs), skill_version ?? null, platform ?? null, now());
    this.db.prepare("INSERT INTO search_fts (kind,task_id,project_root,stage,text) VALUES ('artifact',?,?,?,?)").run(task_id, t.project_root, stage, content);
    return { task_id, stage, version: v, path: artifactAbs(rel) };
  }
  getArtifact(task_id: string, stage: string, version?: number) {
    const r = version
      ? this.db.prepare("SELECT * FROM stage_artifacts WHERE task_id=? AND stage=? AND version=?").get(task_id, stage, version)
      : this.db.prepare("SELECT * FROM stage_artifacts WHERE task_id=? AND stage=? ORDER BY version DESC LIMIT 1").get(task_id, stage);
    if (!r) throw new WorkflowError(`no '${stage}' artifact for ${task_id}`);
    const { input_refs_json, file, content: _legacy, ...a } = r as any;
    return { ...a, content: readFileSync(artifactAbs(file), "utf8"), path: artifactAbs(file), input_refs: p(input_refs_json) };
  }

  openQuestions(task_id: string, stage?: string) {
    const s = stage ?? this.shape(this.row(task_id)).stage;
    const a = this.getArtifact(task_id, s);
    const questions = parseOpenQuestions(a.content);
    return { task_id, stage: s, version: a.version, path: a.path, count: questions.length, questions, display: this.guidance(task_id, s, a.version, a.path, questions) };
  }

  answerQuestions(task_id: string, stage: string, answers: Answer[], accept_suggested: string[] = [], source = "mcp-answers", seen_version?: number) {
    const a = this.getArtifact(task_id, stage);
    if (seen_version !== undefined && a.version !== seen_version) throw new ConflictError(`the ${stage} document changed (v${seen_version} -> v${a.version}) since you read it; reload and answer against the new version`);
    const r = applyAnswers(a.content, answers, accept_suggested);
    const rec = this.recordArtifact(task_id, stage, r.markdown, [{ stage, version: a.version }], undefined, source);
    const recorded = `Recorded ${r.decided.map((d) => d.id).join(", ")} as decisions in ${stage} v${rec.version}.`;
    return { ...rec, decided: r.decided, remaining_count: r.remaining.length, remaining: r.remaining, display: this.guidance(task_id, stage, rec.version, rec.path, r.remaining, recorded) };
  }

  private guidance(task_id: string, stage: string, version: number, path: string, qs: OpenQuestion[], recorded?: string) {
    const stages = this.policy().stages;
    return renderGuidance({ task_id, stage, version, path, qs, nextStage: stages[stages.indexOf(stage) + 1], recorded });
  }

  recordChange(task_id: string, request: string, affects?: string) {
    const t = this.shape(this.row(task_id));
    if (!request.trim()) throw new WorkflowError("request must not be empty");
    const r = this.db.prepare("INSERT INTO change_requests (task_id,stage,request,affects,created_at) VALUES (?,?,?,?,?)").run(task_id, t.stage, request.trim(), affects?.trim() || null, now());
    this.db.prepare("INSERT INTO search_fts (kind,task_id,project_root,stage,text) VALUES ('change',?,?,?,?)").run(task_id, t.project_root, t.stage, `${request}\n${affects ?? ""}`);
    return { ok: true, id: Number(r.lastInsertRowid), changes: this.listChanges(task_id) };
  }

  listChanges(task_id: string, all = false) {
    return this.db.prepare(`SELECT id, stage, request, affects, status, folded_into, created_at FROM change_requests WHERE task_id=? ${all ? "" : "AND status='active'"} ORDER BY id`).all(task_id) as any[];
  }

  foldChanges(task_id: string, folded_into: string, ids?: number[]) {
    this.row(task_id);
    const active = this.listChanges(task_id).filter((c) => !ids || ids.includes(c.id));
    for (const c of active) this.db.prepare("UPDATE change_requests SET status='folded', folded_into=? WHERE id=?").run(folded_into, c.id);
    return { ok: true, folded: active.map((c) => c.id) };
  }

  recordEdgeCase(task_id: string, description: string, decision: string, reasoning: string) {
    const t = this.shape(this.row(task_id));
    this.db
      .prepare("INSERT INTO edge_cases (task_id,description,decision,reasoning,created_at) VALUES (?,?,?,?,?)")
      .run(task_id, description, decision, reasoning, now());
    this.db
      .prepare("INSERT INTO search_fts (kind,task_id,project_root,stage,text) VALUES ('edge_case',?,?,?,?)")
      .run(task_id, t.project_root, t.stage, `${description}\n${decision}\n${reasoning}`);
    return { ok: true };
  }

  updateLinkedRefs(task_id: string, patch: Record<string, unknown>) {
    const t = this.shape(this.row(task_id));
    this.db.prepare("UPDATE tasks SET linked_refs_json=?, updated_at=? WHERE task_id=?").run(j({ ...t.linked_refs, ...patch }), now(), task_id);
    return this.getTask(task_id);
  }

  approve(task_id: string, stage: string, approved_by: string, via: "mcp" | "ui" = "mcp") {
    const task = this.shape(this.row(task_id));
    if (stage === "verification" && via !== "ui") throw new WorkflowError("the verification stage is approved by the developer in the local UI, not from chat or by a run: ask the developer to open the UI and approve it there");
    if (approved_by.startsWith(AUTONOMOUS_PREFIX)) this.autonomy.guardApproval(task_id, stage);
    this.db.prepare("INSERT INTO approvals (task_id,stage,approved_by,created_at) VALUES (?,?,?,?)").run(task_id, stage, approved_by, now());
    void fireHooks("stage_approved", { project_root: task.project_root, task_id, stage });
    return { ok: true, task_id, stage, approved_by };
  }

  private gatesWaiting() {
    const pol = this.policy();
    const out: { t: ReturnType<Workflow["shape"]>; g: NonNullable<ReturnType<Workflow["requiredGate"]>>; hours: number }[] = [];
    const rows = this.db.prepare("SELECT * FROM tasks").all() as any[];
    for (const r of rows) {
      if (pol.terminal_stages.includes(r.stage)) continue;
      const t = this.shape(r);
      const g = this.requiredGate(t, t.stage, pol);
      if (!g || this.isApproved(t.task_id, t.stage)) continue;
      const hasArtifact = this.db.prepare("SELECT 1 FROM stage_artifacts WHERE task_id=? AND stage=?").get(t.task_id, t.stage);
      if (!hasArtifact) continue; // nothing to approve yet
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
    const latest = this.getArtifact(task_id, stage).version;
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

  listTasks(f: { project_root?: string; stage?: string; all?: boolean } = {}) {
    const term = this.policy().terminal_stages;
    const rows = (f.project_root
      ? this.db.prepare("SELECT * FROM tasks WHERE project_root=? ORDER BY created_at DESC").all(normRoot(f.project_root))
      : this.db.prepare("SELECT * FROM tasks ORDER BY created_at DESC").all()) as any[];
    return rows
      .filter((r) => (f.all || !term.includes(r.stage)) && (!f.stage || r.stage === f.stage))
      .map((r) => this.shape(r));
  }

  artifactVersions(task_id: string, stage: string) {
    this.row(task_id);
    return this.db.prepare("SELECT version, created_at, skill_version, platform FROM stage_artifacts WHERE task_id=? AND stage=? ORDER BY version").all(task_id, stage) as { version: number; created_at: string; skill_version: string | null; platform: string | null }[];
  }

  taskView(task_id: string) {
    const task = this.getTask(task_id);
    const pol = this.policy();
    let dispatch: { dispatch_id: string; kind: string; platform: string; status: string; duration_ms?: number } | null = null;
    if (task.dispatch_id) {
      try { const m = readDispatchMeta(task.dispatch_id); dispatch = { dispatch_id: m.dispatch_id, kind: m.kind, platform: m.platform, status: m.status, duration_ms: m.duration_ms }; } catch { /* record pruned */ }
    }
    return {
      task,
      stages: pol.stages,
      terminal_stages: pol.terminal_stages,
      transitions: this.validTransitions(task_id),
      reviews: this.reviewHistory(task_id),
      bug: this.bugs.view(task_id),
      pr_feedback: featureState(task.project_root, "pr_feedback").on ? this.prFeedback.list(task_id) : null,
      ci: featureState(task.project_root, "ci_gate").on ? { ...this.ciStatus(task_id), history: this.ciHistory(task_id) } : null,
      gate: this.pendingGates().find((g) => g.task_id === task_id) ?? null,
      documents: (task.artifacts as { stage: string }[]).map((a) => ({ stage: a.stage, versions: this.artifactVersions(task_id, a.stage) })),
      dispatch,
      questions: this.currentQuestions(task_id, task.stage),
      cost: { usage: usageSummary({ taskId: task_id }).total, budget: budgetStatus(task_id, task.project_root) },
    };
  }

  costView(days?: number) {
    const s = usageSummary({ days });
    const tasks = Object.entries(s.by_task).map(([task_id, row]) => {
      let t: { title: string; stage: string; project_root: string } | null = null;
      try { const x = this.shape(this.row(task_id)); t = { title: x.title, stage: x.stage, project_root: x.project_root }; } catch { /* task deleted: its sessions still count */ }
      return { task_id, title: t?.title ?? "(deleted task)", stage: t?.stage ?? null, project_root: t?.project_root ?? null, ...row };
    }).sort((a, b) => (b.cost_usd - a.cost_usd) || (b.input_tokens + b.output_tokens - a.input_tokens - a.output_tokens));
    return { total: s.total, by_kind: s.by_kind, by_platform: s.by_platform, tasks, note: s.note };
  }

  private currentQuestions(task_id: string, stage: string) {
    try {
      const a = this.getArtifact(task_id, stage);
      const questions = parseOpenQuestions(a.content).map((x) => ({ id: x.id, question: x.question, why: x.why, suggested: x.suggested }));
      return { stage, version: a.version, questions };
    } catch { return null; }
  }

  runs(limit = 10) { return this.autonomy.listRuns(limit); }

  taskRepos(): string[] {
    return (this.db.prepare("SELECT DISTINCT project_root AS r FROM tasks ORDER BY r").all() as { r: string }[]).map((x) => x.r);
  }

  inbox(project_root?: string) {
    const only = project_root ? normRoot(project_root) : null;
    const mine = (root: string) => !only || root === only;
    const pending = this.listTasks({ project_root }).filter((t) => mine(t.project_root));
    const questions: object[] = [];
    for (const t of pending) {
      let q;
      try { q = parseOpenQuestions(this.getArtifact(t.task_id, t.stage).content); } catch { continue; } // no document yet, or unreadable
      if (q.length) questions.push({ task_id: t.task_id, title: t.title, stage: t.stage, project_root: t.project_root, count: q.length, questions: q.map((x) => ({ id: x.id, question: x.question, suggested: x.suggested })) });
    }
    const brief = (t: (typeof pending)[number]) => ({ task_id: t.task_id, title: t.title, stage: t.stage, project_root: t.project_root });
    return {
      approvals: this.pendingGates().filter((g) => mine(g.project_root)),
      questions,
      attention: pending.filter((t) => t.needs_attention && !t.parked_reason).map((t) => ({ ...brief(t), retry_count: t.retry_count })),
      parked: pending.filter((t) => t.parked_reason).map((t) => ({ ...brief(t), reason: t.parked_reason, parked_at: t.parked_at })),
    };
  }

  setDispatch(task_id: string, dispatch_id: string | null, status: "in-flight" | "completed" | "failed" | null, target_files?: string[]) {
    const t = this.shape(this.row(task_id));
    if (status === "in-flight" && t.dispatch_status === "in-flight")
      throw new WorkflowError(`task already has in-flight dispatch ${t.dispatch_id}; check it before dispatching again`);
    this.db
      .prepare("UPDATE tasks SET dispatch_id=?, dispatch_status=?, target_files_json=COALESCE(?,target_files_json), updated_at=? WHERE task_id=?")
      .run(dispatch_id, status, target_files ? j(target_files) : null, now(), task_id);
    return this.getTask(task_id);
  }

  fileOverlaps(task_id: string, files: string[]) {
    const t = this.shape(this.row(task_id));
    return this.listPending(t.project_root)
      .filter((o) => o.task_id !== task_id)
      .map((o) => ({ task_id: o.task_id, title: o.title, base_branch: o.base_branch, same_base: o.base_branch === t.base_branch, files: o.target_files.filter((f) => files.includes(f)) }))
      .filter((o) => o.files.length);
  }

  searchPrecedent(query: string, project_root?: string, limit = 10) {
    const q = query
      .replace(/[^\p{L}\p{N}\s]/gu, " ")
      .split(/\s+/)
      .filter(Boolean)
      .map((w) => `"${w}"`)
      .join(" OR ");
    if (!q) return [];
    const root = project_root ? normRoot(project_root) : null;
    const sql = `SELECT kind, task_id, stage, snippet(search_fts, 4, '[', ']', '...', 24) AS snippet FROM search_fts
      WHERE search_fts MATCH ? ${project_root ? "AND project_root = ?" : ""} ORDER BY rank LIMIT ?`;
    const rows = this.db.prepare(sql).all(...(root ? [q, root, limit] : [q, limit]));
    this.db.prepare("INSERT INTO search_log (query,project_root,hits,created_at) VALUES (?,?,?,?)").run(query, root, rows.length, now());
    return rows;
  }

  reviewSignal(project_root: string) {
    const root = normRoot(project_root);
    const pol = this.policy();
    const last = (this.db.prepare("SELECT MAX(created_at) AS t FROM review_marks WHERE project_root=?").get(root) as any).t as string | null;
    const since = last ?? "";
    const edge = (this.db
      .prepare("SELECT COUNT(*) AS n FROM edge_cases e JOIN tasks t ON t.task_id=e.task_id WHERE t.project_root=? AND e.created_at>?")
      .get(root, since) as any).n as number;
    const exhausted = pol.max_test_retries > 0
      ? ((this.db
          .prepare("SELECT COUNT(*) AS n FROM tasks WHERE project_root=? AND retry_count>=? AND updated_at>?")
          .get(root, pol.max_test_retries, since) as any).n as number)
      : 0;
    const problems = edge + exhausted;
    const threshold = pol.edge_case_review_after;
    const due = threshold > 0 && problems >= threshold;
    const pending_candidates = this.candidates.pendingCount(root);
    return {
      due, problems, edge_cases: edge, retries_exhausted: exhausted, threshold, last_reviewed_at: last,
      pending_candidates,
      message: due
        ? `${problems} problems logged since ${last ? `the last review (${last})` : "the start"} (${edge} edge cases, ${exhausted} tasks out of test retries). Offer edge-case-review to the human as an option; never run it unasked.`
        : threshold === 0 ? "edge-case review prompt is turned off (edge_case_review_after = 0)" : `${problems} of ${threshold} problems since the last review; nothing to offer yet`,
    };
  }

  markReviewed(project_root: string) {
    const ts = now();
    this.db.prepare("INSERT INTO review_marks (project_root,created_at) VALUES (?,?)").run(normRoot(project_root), ts);
    return { ok: true, reviewed_at: ts };
  }

  zeroHitSearches(limit = 50) {
    return this.db.prepare("SELECT query, project_root, created_at FROM search_log WHERE hits=0 ORDER BY id DESC LIMIT ?").all(limit);
  }

  deleteTask(task_id: string, include_children = false) {
    const t = this.shape(this.row(task_id));
    const kids = this.listChildren(task_id);
    if (kids.length && !include_children)
      throw new WorkflowError(`task has ${kids.length} child task(s) (${kids.map((k) => k.task_id).join(", ")}); remove them too with include_children=true, or remove them first`);
    const ids = [task_id, ...kids.map((k) => k.task_id)];
    for (const id of ids) {
      const r = this.shape(this.row(id));
      if (r.dispatch_status === "in-flight") throw new WorkflowError(`task ${id} has an in-flight dispatch (${r.dispatch_id}); wait for it or cancel the task first`);
    }
    this.db.exec("BEGIN");
    try {
      for (const id of [...ids].reverse()) {
        for (const table of ["transitions", "stage_artifacts", "edge_cases", "change_requests", "approvals", "autonomy_log", "search_fts"])
          this.db.prepare(`DELETE FROM ${table} WHERE task_id=?`).run(id);
        this.db.prepare("DELETE FROM tasks WHERE task_id=?").run(id);
      }
      this.db.exec("COMMIT");
    } catch (e) { this.db.exec("ROLLBACK"); throw e; }
    for (const id of ids) rmSync(artifactAbs(`${ARTIFACTS_DIR}/${id}`), { recursive: true, force: true });
    return { removed: ids, title: t.title, note: (t.branch ? `git branch ${t.branch} (if any)` : "its git branch (if any)") + " was NOT deleted" };
  }

  backup(retain = 14) {
    const dir = join(dataDir(), "backups");
    mkdirSync(dir, { recursive: true });
    const day = new Date().toISOString().slice(0, 10);
    const target = join(dir, `workflow-${day}.db`);
    if (existsSync(target)) return target;
    this.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    copyFileSync(this.file, target);
    for (const name of ["learnings", ARTIFACTS_DIR]) {
      const src = join(name === "learnings" ? teamDir() : dataDir(), name);
      if (existsSync(src)) cpSync(src, join(dir, `${name}-${day}`), { recursive: true });
    }
    for (const prefix of ["workflow-", "learnings-", `${ARTIFACTS_DIR}-`]) {
      const files = readdirSync(dir).filter((f) => f.startsWith(prefix)).sort();
      for (const f of files.slice(0, Math.max(0, files.length - retain))) {
        try { rmSync(join(dir, f), { recursive: true, force: true }); } catch { /* best effort */ }
      }
    }
    return target;
  }
}
