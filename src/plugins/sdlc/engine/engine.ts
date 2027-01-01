import { redactForRepo } from "../../../config/redact.js";
import { BUG_STAGE, LESSONS_STAGE, nextAction, taskKind, type TaskKind, type WorkState, type Action, type Artifacts, type EnginePolicy, type TaskState } from "./next-action.js";
import { bugFixScope } from "./instructions.js";
import type { ArtifactInfo, DispatchPort, TaskInfo, WorkflowPort } from "./ports.js";
import { appendAssessmentRecord, assessmentRecords } from "../stores/assessment-store.js";
import { Settler } from "./settle.js";
import { Actions } from "./actions.js";
import { MAX_WAIT_SECONDS, RUNNING, TAIL, type Outcome, type StepResult, type StepOptions, type Observation } from "./engine-types.js";
export type { Outcome, StepResult, StepOptions } from "./engine-types.js";
import { chooseTier, stageTier } from "../../../shared/tier.js";
import { sessionRole } from "./session-role.js";

export class Engine {
  private settler: Settler;
  private actions: Actions;
  constructor(private wf: WorkflowPort, private dx: DispatchPort) {
    this.settler = new Settler(wf, dx);
    this.actions = new Actions(wf, dx);
  }

  async observe(task_id: string, opts: StepOptions = {}): Promise<Observation> {
    const info = this.wf.task(task_id);
    const pipe = this.wf.pipeline(task_id);
    const policy: EnginePolicy = { pipeline: pipe.stages, after_pipeline: pipe.after, max_attempts: pipe.max_attempts, ends: pipe.ends };
    const docs: Record<string, ArtifactInfo> = {};
    for (const s of pipe.stages) {
      const d = this.wf.artifact(task_id, s);
      if (d) docs[s] = d;
    }
    const kind = taskKind(info.kind, info.description);
    if (kind === "bug" && info.stage === "implementation") {
      const d = this.wf.artifact(task_id, BUG_STAGE);
      if (d) docs[BUG_STAGE] = d;
    }
    const artifacts: Artifacts = Object.fromEntries(Object.entries(docs).map(([s, d]) => [s, { version: d.version, open_questions: d.open_questions }]));
    const last = await this.settler.lastDispatch(info, docs);
    const work = await this.workState(info, pipe.max_test_retries, docs, kind);
    const state: TaskState = {
      task_id, stage: info.stage, terminal: info.terminal, parked_reason: info.parked_reason, autonomous: info.autonomous, rewrite_pending: info.rewrite === "pending",
      kind, dispatch_id: info.dispatch_id, dispatch_status: info.dispatch_status,
      last_dispatch: last ? { dispatch_id: last.dispatch_id, status: last.status, error: last.error, read_only_violation: last.read_only_violation } : null,
      attempts: this.dx.attempts(task_id, info.stage, info.stage_entered_at),
      work, gates: this.wf.gates(task_id), review: await this.reviewState(info, !!opts.start_review),
    };
    return { info, state, artifacts, policy, pipeline: pipe, docs };
  }

  private async workState(info: TaskInfo, max_test_retries: number, docs: Record<string, ArtifactInfo>, kind: TaskKind): Promise<TaskState["work"]> {
    const implementing = info.stage === "implementation";
    const coding = implementing ? await this.dx.latest(info.task_id, "coding", info.stage_entered_at) : null;
    const tests = info.stage === "test" ? await this.dx.latest(info.task_id, "test", info.stage_entered_at) : null;
    const lastCoding = implementing ? await this.dx.latest(info.task_id, "coding", "") : null;
    const earlier = implementing && info.retry_count > 0 ? await this.dx.latest(info.task_id, "test", "") : null;
    const always = kind === "bug" || this.wf.testsFirst(info.project_root);
    const written = implementing && (kind === "bug" || kind === "feature") ? await this.dx.latest(info.task_id, "test-authoring", "") : null;
    const authoring = always || written?.status !== "failed" ? written : null;
    const testsFirst = always || !!authoring;
    const red = authoring ? await this.dx.redRun(info.task_id, authoring.started_at) : null;
    const baseline = implementing && !lastCoding ? await this.dx.latest(info.task_id, "test", "") : null;
    return {
      authoring: authoring ? { dispatch_id: authoring.dispatch_id, status: authoring.status, frozen_files: authoring.facts.frozen_files.length, scope_violation: authoring.facts.scope_violation, error: authoring.error } : null,
      red: red ? { dispatch_id: red.dispatch_id, status: red.status, verdict: red.facts.verdict, error: red.error } : null,
      baseline: baseline ? { dispatch_id: baseline.dispatch_id, status: baseline.status, passed: baseline.facts.passed, error: baseline.status === "failed" && baseline.facts.passed === null ? baseline.error : null } : null,
      bug: implementing && kind === "bug" ? this.bugState(info.task_id, docs) : null,
      coded_before: !!lastCoding,
      branch: info.branch, branch_error: info.branch_error, retry_count: info.retry_count, max_test_retries,
      tests_first: testsFirst, test_command: !!this.dx.testCommand(info.project_root),
      coding: coding ? { dispatch_id: coding.dispatch_id, status: coding.status, success: coding.facts.success, error: coding.error, summary: coding.facts.summary, spec_wrong: coding.facts.spec_wrong, spec_issue: coding.facts.spec_issue, needs_clarification: coding.facts.needs_clarification, question: coding.facts.question, frozen_test_violation: coding.facts.frozen_test_violation } : null,
      tests: tests ? { dispatch_id: tests.dispatch_id, status: tests.status, passed: tests.facts.passed, error: tests.status === "failed" && tests.facts.passed === null ? tests.error : null } : null,
      review_feedback: implementing && !coding ? this.wf.reviewFeedback(info.task_id, lastCoding?.started_at ?? null) : null,
      failed_tests_output: earlier && earlier.facts.passed === false ? (earlier.facts.output_tail ?? "").slice(-TAIL) : null,
    };
  }

  private bugState(task_id: string, docs: Record<string, ArtifactInfo>): WorkState["bug"] {
    const b = this.wf.bug(task_id);
    return b ? { ...b, fix_scope: docs[BUG_STAGE] ? bugFixScope(docs[BUG_STAGE].content) : [] } : null;
  }

  private async reviewState(info: TaskInfo, requested: boolean): Promise<TaskState["review"]> {
    if (info.stage !== "review") return { pending: null, requested, done_block: null };
    const id = this.wf.pendingReview(info.task_id, info.stage_entered_at);
    let pending: TaskState["review"]["pending"] = null;
    if (id) {
      let running = false;
      try { running = RUNNING.has((await this.dx.view(id, 0)).status); } catch { running = false; }
      pending = { dispatch_id: id, running };
    }
    return { pending, requested, done_block: this.wf.transitionBlock(info.task_id, "done"), lessons_due: this.wf.lessonsDue(info.task_id) };
  }

  async next(task_id: string): Promise<Action> {
    const o = await this.observe(task_id);
    return this.safe(o.info, nextAction(o.state, o.policy, o.artifacts));
  }

  async step(task_id: string, opts: StepOptions = {}): Promise<StepResult> {
    let o = await this.observe(task_id, opts);
    let action = nextAction(o.state, o.policy, o.artifacts);
    let waiting: string | null = null;
    if (!opts.dry_run) {
      const first = await this.gateAssessment(o, action, opts);
      if (first.rerouted) {
        o = await this.observe(task_id, opts);
        action = nextAction(o.state, o.policy, o.artifacts);
        waiting = (await this.gateAssessment(o, action, opts)).waiting;
      } else waiting = first.waiting;
    }
    const done = waiting ? { outcome: "waiting" as const, detail: waiting } : await this.perform(o, action, opts);
    const after = this.wf.task(task_id);
    if (!opts.dry_run) await this.logOutcome(after);
    let next: Action | null = null;
    try { next = await this.next(task_id); } catch { next = null; }
    return {
      task_id, stage_before: o.info.stage, stage_after: after.stage, action: this.safe(o.info, action),
      outcome: done.outcome, detail: this.text(o.info, done.detail), ...(done.dispatch_id ? { dispatch_id: done.dispatch_id } : {}),
      ...(done.artifact ? { artifact: done.artifact } : {}), warnings: (done.warnings ?? []).map((w) => this.text(o.info, w)), next,
    };
  }

  private async gateAssessment(o: Observation, action: Action, opts: StepOptions): Promise<{ waiting: string | null; rerouted: boolean }> {
    const { info } = o;
    const none = { waiting: null, rerouted: false };
    const needs = action.kind === "dispatch" || action.kind === "start_review";
    const wait = needs ? Math.min(MAX_WAIT_SECONDS, Math.max(0, Math.floor(opts.wait_seconds ?? 0))) : 0;
    let a;
    try { a = await this.dx.assess({ task_id: info.task_id, project_root: info.project_root, title: info.title, description: info.description, wait_seconds: wait }); }
    catch { return none; }
    if (!a.required) return none;
    info.addendum = a.prompt_addendum;
    if (a.status === "pending") return { waiting: needs ? `the assessment ${a.dispatch_id} is still running; no session may start before it is recorded, so advance again` : null, rerouted: false };
    if (a.rewrite.status === "pending") return { waiting: needs ? "the assessment rewrote the request and the user has not approved it yet; no session may start before they decide (get_request_rewrite, decide_request_rewrite)" : null, rerouted: false };
    if (this.wf.routeTask(info.task_id, { status: a.status, assessment: a.assessment })) return { waiting: null, rerouted: true };
    if (action.kind !== "dispatch" && action.kind !== "start_review") return none;
    if (action.kind === "dispatch" && action.stage === LESSONS_STAGE) return none;
    const routeTier = this.wf.routing(info.project_root) !== "triage" ? o.pipeline.route_tier ?? undefined : undefined;
    const choice = chooseTier({ status: a.status, assessment: a.assessment, breaking: info.flags.breaking, reversible: info.flags.reversible, retried_after_test_failure: info.retry_count > 0, review_changes_requested: this.wf.reviewRetries(info.task_id) > 0, route_tier: routeTier, rewrite: a.rewrite.status });
    const role = sessionRole(action);
    const staged = stageTier(choice, role);
    o.tier = staged;
    o.task_tier = choice.tier;
    o.role = role;
    appendAssessmentRecord({ type: "tier", at: new Date().toISOString(), task_id: info.task_id, tier: choice.tier, reasons: staged.reasons, ...(choice.floored ? { floored: true as const } : {}), stage: role, stage_tier: staged.tier });
    return none;
  }

  private async logOutcome(info: TaskInfo): Promise<void> {
    try {
      if (!assessmentRecords(info.task_id).some((r) => r.type === "result")) return;
      const coding = await this.dx.latest(info.task_id, "coding", "");
      const files_changed = new Set(coding?.facts.files_touched ?? []).size;
      appendAssessmentRecord({ type: "outcome", at: new Date().toISOString(), task_id: info.task_id, stage: this.wf.task(info.task_id).stage, retry_count: info.retry_count, test_failures: info.retry_count, files_changed });
    } catch { return; }
  }

  private async perform(o: Observation, action: Action, opts: StepOptions): Promise<{ outcome: Outcome; detail: string; dispatch_id?: string; artifact?: StepResult["artifact"]; warnings?: string[] }> {
    if (opts.dry_run) return { outcome: "planned", detail: "dry run: nothing was done" };
    switch (action.kind) {
      case "dispatch": return action.stage === LESSONS_STAGE ? this.actions.startLessons(o, action) : action.mode === "coding" ? this.actions.startCoding(o, action) : action.mode === "authoring" ? this.actions.startAuthoring(o, action) : this.actions.startStage(o, action);
      case "wait_dispatch": return this.settler.settle(o, action.dispatch_id, opts.wait_seconds ?? 0);
      case "transition": return this.actions.moveOn(o, action.target, action.reason, !!action.needs_attention);
      case "await_human_approval": return { outcome: "none", detail: `the ${action.stage} needs the human's approval (approve_stage); advance never approves a gate` };
      case "await_human_answer": return this.answerFromSuggestions(o, action.stage, action.questions.length);
      case "run_tests": return this.actions.runTests(o, !!action.expect_fail);
      case "record_reproduction": return this.actions.recordReproduction(o, action);
      case "start_review": return this.actions.startReview(o);
      case "review_result": return this.actions.reviewResult(o, action.dispatch_id);
      case "needs_judgment": return { outcome: "none", detail: action.why };
      case "done": return { outcome: "none", detail: action.why };
    }
  }













  private answerFromSuggestions(o: Observation, stage: string, open: number): { outcome: Outcome; detail: string } {
    const ids = this.wf.acceptSuggestedAnswers(o.info.task_id, stage);
    if (!ids.length) return { outcome: "none", detail: `${open} open question(s) in the ${stage} wait for an answer` };
    const left = open - ids.length;
    return { outcome: "recorded", detail: `accepted the suggested answer for ${ids.join(", ")} in the ${stage} and logged each as an edge case; the human can revise the ${stage} to change them${left ? `. ${left} question(s) have no suggestion and wait for an answer` : ""}` };
  }

  private text(info: TaskInfo, s: string): string {
    return redactForRepo(info.project_root, s)?.text ?? s;
  }

  private safe(info: TaskInfo, a: Action): Action {
    const t = (s: string) => this.text(info, s);
    switch (a.kind) {
      case "dispatch": return { ...a, feedback: a.feedback.map(t), why: t(a.why) };
      case "await_human_answer": return { ...a, questions: a.questions.map((q) => ({ id: q.id, question: t(q.question) })) };
      case "needs_judgment": return { ...a, why: t(a.why) };
      case "done": return { ...a, why: t(a.why) };
      case "transition": return { ...a, reason: t(a.reason) };
      default: return a;
    }
  }
}
