import { checkHooks, fireHooks } from "../stores/hooks.js";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { dataDir, normRoot } from "../../../shared/paths.js";
import { branchName, teamDir } from "../../../config/config.js";
import type { CiCheckInput } from "./ci-gate.js";
import { loadPolicy, policyVersion, type Policy, type RouteName } from "./policy.js";
import type { Assessment } from "../../../shared/assessment.js";
import type { AssessmentState } from "../../../shared/tier.js";
import { prepareDatabase, normaliseRoots } from "./open.js";
import { WorkflowError } from "../../../shared/errors.js";
import { recordHumanDecision } from "../stores/review-outcomes.js";
import { readDispatchMeta } from "../stores/dispatch-store.js";
import { Autonomy } from "./autonomy.js";
import { Candidates } from "./candidates.js";
import { PrFeedback } from "./pr-feedback.js";
import { Bugs, type TaskKind } from "./bug.js";
import { Gates, isHeavy, isRisky } from "./gates.js";
import { DbSchema } from "./db-schema.js";
import { Deploys } from "./deploy.js";
import { Views } from "./views.js";
import { Approvals } from "./approvals.js";
import { Cycles } from "./cycles.js";
import { Artifacts } from "./artifacts.js";
import { Routing } from "./routing.js";
import { Tasks } from "./tasks.js";
import { ARTIFACTS_DIR } from "./artifact-paths.js";
import { type ComputedTriage, type TriageRules } from "./triage.js";
import { addOpenQuestion, type Answer } from "./questions.js";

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

export type TaskShape = ReturnType<Workflow["shape"]>;

export { normRoot };

export class Workflow {
  db: DatabaseSync;
  readonly autonomy: Autonomy;
  readonly candidates: Candidates;
  readonly prFeedback: PrFeedback;
  readonly bugs: Bugs;
  readonly gates: Gates;
  readonly dbSchema: DbSchema;
  readonly deploys: Deploys;
  readonly views: Views;
  readonly approvals: Approvals;
  readonly cycles: Cycles;
  readonly artifacts: Artifacts;
  readonly routing: Routing;
  readonly tasks: Tasks;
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
      this.gates = new Gates(this);
      this.dbSchema = new DbSchema(this);
      this.deploys = new Deploys(this);
      this.views = new Views(this);
      this.approvals = new Approvals(this);
      this.cycles = new Cycles(this);
      this.artifacts = new Artifacts(this);
      this.routing = new Routing(this);
      this.tasks = new Tasks(this);
      return;
    }
    this.db = new DatabaseSync(file);
    prepareDatabase(this.db);
    this.autonomy = new Autonomy(this);
    this.candidates = new Candidates(this);
    this.prFeedback = new PrFeedback(this);
    this.bugs = new Bugs(this);
    this.gates = new Gates(this);
    this.dbSchema = new DbSchema(this);
    this.deploys = new Deploys(this);
    this.views = new Views(this);
    this.approvals = new Approvals(this);
    this.cycles = new Cycles(this);
    this.artifacts = new Artifacts(this);
    this.routing = new Routing(this);
    this.tasks = new Tasks(this);
    normaliseRoots(this.db);
  }

  policy(): Policy {
    return loadPolicy();
  }

  static isHeavy(f: Flags, rules?: TriageRules) {
    return isHeavy(f, rules);
  }
  static isRisky(f: Flags) {
    return isRisky(f);
  }
  static branchFor(t: { task_id: string; project_root: string; linked_refs?: any }) {
    return branchName(t);
  }

  row(task_id: string): any {
    const r = this.db.prepare("SELECT * FROM tasks WHERE task_id=?").get(task_id);
    if (!r) throw new WorkflowError(`unknown task_id '${task_id}'`);
    return r;
  }
  shape(r: any) {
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
      route: (r.route ?? null) as RouteName | null,
      route_reasons: (p(r.route_reasons_json) ?? []) as string[],
      route_source: (r.route_source ?? null) as "triage" | "setting" | "assessment" | null,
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

  createTask(a: Parameters<Tasks["createTask"]>[0]) { return this.tasks.createTask(a); }

  rewriteView(task_id: string) { return this.routing.rewriteView(task_id); }

  decideRewrite(task_id: string, a: { decision: "approved" | "rejected"; by: string; edited?: unknown }) { return this.routing.decideRewrite(task_id, a); }


  routeTask(task_id: string, a: { status: AssessmentState; assessment?: Assessment | null }) { return this.routing.routeTask(task_id, a); }




  setBase(task_id: string, base_branch: string) { return this.tasks.setBase(task_id, base_branch); }

  requireImplementationStage(task_id: string) { return this.tasks.requireImplementationStage(task_id); }

  getTask(task_id: string) { return this.tasks.getTask(task_id); }

  findTask(ref: string) { return this.tasks.findTask(ref); }

  resolveRepo(ref: { project_root?: string; repo?: string }) { return this.tasks.resolveRepo(ref); }

  listPending(project_root: string) { return this.tasks.listPending(project_root); }
  listChildren(task_id: string) { return this.tasks.listChildren(task_id); }

  requirementGate(task_id: string) { return this.gates.requirementGate(task_id); }

  testLevelsGate(task_id: string) { return this.gates.testLevelsGate(task_id); }

  waiveTestLevelsGate(task_id: string, reason: string) { return this.gates.waiveTestLevelsGate(task_id, reason); }

  waiveRequirementGate(task_id: string, reason: string) { return this.gates.waiveRequirementGate(task_id, reason); }

  validTransitions(task_id: string) {
    return this.gates.validTransitions(task_id);
  }

  transition(task_id: string, next: string, reason: string, needs_attention = false, automatic = false) {
    const t = this.shape(this.row(task_id));
    const pol = this.policy();
    const blocked = this.gates.blockReason(t, next, pol);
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

  handleReviewResult(task_id: string, review_dispatch_id: string) { return this.cycles.handleReviewResult(task_id, review_dispatch_id); }

  handleCiResult(task_id: string, a: { pr_number: number; head_sha?: string; checks: CiCheckInput[] }) { return this.cycles.handleCiResult(task_id, a); }

  waiveCiGate(task_id: string, reason: string) { return this.cycles.waiveCiGate(task_id, reason); }

  ciHistory(task_id: string) { return this.cycles.ciHistory(task_id); }

  ciStatus(task_id: string) { return this.cycles.ciStatus(task_id); }

  reviewHistory(task_id: string) { return this.cycles.reviewHistory(task_id); }

  reportSpecWrongFrom(task_id: string, return_to: string, a: { dispatch_id?: string; issue?: string; evidence?: string }) {
    let issue = a.issue;
    if (!issue && a.dispatch_id) {
      const m = readDispatchMeta(a.dispatch_id);
      if (m.task_id !== task_id) throw new WorkflowError(`dispatch ${a.dispatch_id} belongs to task ${m.task_id}, not ${task_id}`);
      if (!m.spec_wrong) throw new WorkflowError(`dispatch ${a.dispatch_id} did not report a wrong spec`);
      issue = m.spec_issue ?? undefined;
    }
    if (!issue) throw new WorkflowError("give dispatch_id of a spec_wrong dispatch, or issue text");
    return this.reportSpecWrong(task_id, issue, return_to, a.evidence);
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

  recordStageArtifact(task_id: string, stage: string, a: Parameters<Artifacts["recordStageArtifact"]>[2]) { return this.artifacts.recordStageArtifact(task_id, stage, a); }
  testLevelsReport(task_id: string) { return this.gates.testLevelsReport(task_id); }
  recordArtifact(task_id: string, stage: string, content: string, input_refs?: object[], skill_version?: string, platform?: string) { return this.artifacts.recordArtifact(task_id, stage, content, input_refs, skill_version, platform); }

  verifyContext(task_id: string) { return this.artifacts.verifyContext(task_id); }

  recordVerification(task_id: string, dispatch_id: string) { return this.artifacts.recordVerification(task_id, dispatch_id); }

  getArtifact(task_id: string, stage: string, version?: number) { return this.artifacts.getArtifact(task_id, stage, version); }

  openQuestions(task_id: string, stage?: string) { return this.artifacts.openQuestions(task_id, stage); }

  answerQuestions(task_id: string, stage: string, answers: Answer[], accept_suggested: string[] = [], source = "mcp-answers", seen_version?: number) { return this.artifacts.answerQuestions(task_id, stage, answers, accept_suggested, source, seen_version); }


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

  approve(task_id: string, stage: string, approved_by: string, via: "mcp" | "ui" = "mcp") { return this.approvals.approve(task_id, stage, approved_by, via); }

  pendingGates() { return this.approvals.pendingGates(); }

  approveWaiting(task_id: string, stage: string, approved_by: string, seen_version: number) { return this.approvals.approveWaiting(task_id, stage, approved_by, seen_version); }

  checkGates() { return this.approvals.checkGates(); }

  listTasks(f: { project_root?: string; stage?: string; all?: boolean } = {}) { return this.tasks.listTasks(f); }

  artifactVersions(task_id: string, stage: string) { return this.artifacts.artifactVersions(task_id, stage); }

  taskView(task_id: string) { return this.views.taskView(task_id); }

  costView(days?: number) { return this.views.costView(days); }

  runs(limit = 10) { return this.views.runs(limit); }

  taskRepos() { return this.views.taskRepos(); }

  inbox(project_root?: string) { return this.views.inbox(project_root); }

  setDispatch(task_id: string, dispatch_id: string | null, status: "in-flight" | "completed" | "failed" | null, target_files?: string[]) { return this.tasks.setDispatch(task_id, dispatch_id, status, target_files); }

  fileOverlaps(task_id: string, files: string[]) { return this.views.fileOverlaps(task_id, files); }

  searchPrecedent(query: string, project_root?: string, limit = 10) { return this.views.searchPrecedent(query, project_root, limit); }

  reviewSignal(project_root: string) { return this.views.reviewSignal(project_root); }

  markReviewed(project_root: string) { return this.views.markReviewed(project_root); }

  zeroHitSearches(limit = 50) { return this.views.zeroHitSearches(limit); }

  deleteTask(task_id: string, include_children = false) { return this.tasks.deleteTask(task_id, include_children); }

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
