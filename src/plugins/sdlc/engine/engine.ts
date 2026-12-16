import { redactForRepo } from "../../../config/redact.js";
import { BUG_STAGE, nextAction, taskKind, type TaskKind, type WorkState, type Action, type Artifacts, type EnginePolicy, type InputRef, type TaskState } from "./next-action.js";
import { BUILDERS, authoringInstructions, bugFixScope, codingInstructions, planScope, reviewContext, type PriorDocument } from "./instructions.js";
import type { ArtifactInfo, DispatchPort, DispatchView, PipelineInfo, TaskInfo, WorkflowPort } from "./ports.js";
import { appendAssessmentRecord, assessmentRecords } from "../stores/assessment-store.js";
import { chooseTier, type TierChoice } from "../../../shared/tier.js";

export type Outcome = "planned" | "reviewed" | "coded" | "authored" | "tested" | "dispatched" | "waiting" | "recorded" | "dispatch_failed" | "transitioned" | "blocked" | "none";

export interface StepResult {
  task_id: string;
  stage_before: string;
  stage_after: string;
  action: Action;
  outcome: Outcome;
  detail: string;
  dispatch_id?: string;
  artifact?: { stage: string; version: number; path: string };
  warnings: string[];
  next: Action | null;
}

export interface StepOptions {
  start_review?: boolean;
  wait_seconds?: number;
  dry_run?: boolean;
}

interface Observation {
  info: TaskInfo;
  state: TaskState;
  artifacts: Artifacts;
  policy: EnginePolicy;
  pipeline: PipelineInfo;
  docs: Record<string, ArtifactInfo>;
  tier?: TierChoice;
}

const MAX_WAIT_SECONDS = 55;
const TAIL = 4000;
const RUNNING = new Set(["in-flight", "waiting_for_developer", "paused"]);

export class Engine {
  constructor(private wf: WorkflowPort, private dx: DispatchPort) {}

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
    const last = await this.lastDispatch(info, docs);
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
    const testsFirst = this.wf.testsFirst(info.project_root);
    const authoring = implementing && (testsFirst && kind === "feature" || kind === "bug") ? await this.dx.latest(info.task_id, "test-authoring", "") : null;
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
    return { pending, requested, done_block: this.wf.transitionBlock(info.task_id, "done") };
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
    if (a.status === "pending") return { waiting: needs ? `the assessment ${a.dispatch_id} is still running; no session may start before it is recorded, so advance again` : null, rerouted: false };
    if (a.rewrite.status === "pending") return { waiting: needs ? "the assessment rewrote the request and the user has not approved it yet; no session may start before they decide (get_request_rewrite, decide_request_rewrite)" : null, rerouted: false };
    if (this.wf.routing(info.project_root) === "assessment") {
      const r = this.wf.routeTask(info.task_id, { status: a.status, assessment: a.assessment });
      if (r) return { waiting: null, rerouted: true };
    }
    if (action.kind !== "dispatch") return none;
    const routeTier = this.wf.routing(info.project_root) !== "triage" ? o.pipeline.route_tier ?? undefined : undefined;
    const choice = chooseTier({ status: a.status, assessment: a.assessment, breaking: info.flags.breaking, reversible: info.flags.reversible, retried_after_test_failure: info.retry_count > 0, review_changes_requested: this.wf.reviewRetries(info.task_id) > 0, route_tier: routeTier, rewrite: a.rewrite.status });
    o.tier = choice;
    appendAssessmentRecord({ type: "tier", at: new Date().toISOString(), task_id: info.task_id, tier: choice.tier, reasons: choice.reasons });
    return none;
  }

  private tierNote(o: Observation): string {
    return o.tier ? ` [model tier ${o.tier.tier}: ${o.tier.reasons.join(", ")}]` : "";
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
      case "dispatch": return action.mode === "coding" ? this.startCoding(o, action) : action.mode === "authoring" ? this.startAuthoring(o, action) : this.startStage(o, action);
      case "wait_dispatch": return this.settle(o, action.dispatch_id, opts.wait_seconds ?? 0);
      case "transition": return this.moveOn(o, action.target, action.reason, !!action.needs_attention);
      case "await_human_approval": return { outcome: "none", detail: `the ${action.stage} needs the human's approval (approve_stage); advance never approves a gate` };
      case "await_human_answer": return { outcome: "none", detail: `${action.questions.length} open question(s) in the ${action.stage} wait for an answer` };
      case "run_tests": return this.runTests(o, !!action.expect_fail);
      case "record_reproduction": return this.recordReproduction(o, action);
      case "start_review": return this.startReview(o);
      case "review_result": return this.reviewResult(o, action.dispatch_id);
      case "needs_judgment": return { outcome: "none", detail: action.why };
      case "done": return { outcome: "none", detail: action.why };
    }
  }

  private async startStage(o: Observation, action: Extract<Action, { kind: "dispatch" }>) {
    const { info } = o;
    if (!action.skill) return { outcome: "blocked" as const, detail: "the action names no skill" };
    const prior: PriorDocument[] = action.inputs.map((i) => o.docs[i.stage]).map((d) => ({ stage: d.stage, version: d.version, content: d.content }));
    const revising = action.feedback.length ? o.docs[action.stage] ?? null : null;
    const refs: InputRef[] = [...action.inputs, ...(revising ? [{ stage: revising.stage, version: revising.version }] : [])];
    const instructions = BUILDERS[action.stage]({
      task: { title: info.title, description: info.description, kind: o.state.kind, request: info.request, flags: info.flags },
      prior, changes: this.wf.changes(info.task_id), feedback: action.feedback,
      previous: revising ? { stage: revising.stage, version: revising.version, content: revising.content } : null,
      testLevels: action.stage === "plan" && this.wf.testLevelsOn(info.project_root),
    });
    let started: { dispatch_id: string; platform: string; skill_version: string };
    try {
      started = await this.dx.startAnalysis({ task_id: info.task_id, project_root: info.project_root, stage: action.stage, skill: action.skill, instructions, input_refs: refs, tier: o.tier?.tier });
    } catch (e: any) {
      return { outcome: "blocked" as const, detail: `the dispatch was refused: ${String(e?.message ?? e)}` };
    }
    try {
      this.wf.setDispatch(info.task_id, started.dispatch_id, "in-flight");
    } catch (e) {
      await this.dx.cancel(started.dispatch_id, "another advance already started a dispatch for this task").catch(() => undefined);
      throw e;
    }
    return { outcome: "dispatched" as const, detail: `started ${action.skill} on ${started.platform} (${action.why})${this.tierNote(o)}`, dispatch_id: started.dispatch_id };
  }

  private async startCoding(o: Observation, action: Extract<Action, { kind: "dispatch" }>) {
    const { info } = o;
    const doc = (s: string): PriorDocument | null => (o.docs[s] ? { stage: s, version: o.docs[s].version, content: o.docs[s].content } : null);
    const plan = doc("plan");
    const bugAnalysis = doc(BUG_STAGE);
    const target = bugAnalysis ? bugFixScope(bugAnalysis.content) : plan ? planScope(plan.content) : [];
    const instructions = codingInstructions({
      bugAnalysis,
      task: { title: info.title, description: info.description, kind: o.state.kind, request: info.request, flags: info.flags },
      requirement: doc("requirement"), plan, changes: this.wf.changes(info.task_id), failure: action.feedback.join("\n\n") || null, retryCount: info.retry_count,
    });
    let started: { dispatch_id: string; platform: string };
    try {
      started = await this.dx.startCoding({ task_id: info.task_id, project_root: info.project_root, stage: action.stage, branch: info.branch!, base_branch: info.base_branch, instructions, target_files: target, frozen_from: action.frozen_from ?? null, input_refs: action.inputs, retrying: info.retry_count > 0, tier: o.tier?.tier });
    } catch (e: any) {
      return { outcome: "blocked" as const, detail: `the coding dispatch was refused: ${String(e?.message ?? e)}` };
    }
    try {
      this.wf.setDispatch(info.task_id, started.dispatch_id, "in-flight", target.length ? target : undefined);
    } catch (e) {
      await this.dx.cancel(started.dispatch_id, "another advance already started a dispatch for this task").catch(() => undefined);
      throw e;
    }
    const overlaps = this.wf.overlaps(info.task_id, target).map((x) => `${x.task_id} also touches ${x.files.join(", ")} (${x.same_base ? "same base branch" : "a different base branch: the stories only meet if both are merged into one branch later"})`);
    return { outcome: "dispatched" as const, detail: `started a coding session on ${started.platform}, branch ${info.branch} (${action.why})${this.tierNote(o)}`, dispatch_id: started.dispatch_id, warnings: overlaps };
  }

  private recordReproduction(o: Observation, action: Extract<Action, { kind: "record_reproduction" }>) {
    try {
      this.wf.recordReproduction(o.info.task_id, action.test_dispatch_id, action.run_dispatch_id);
    } catch (e: any) {
      return { outcome: "blocked" as const, detail: `the server refuses the reproduction: ${String(e?.message ?? e)}` };
    }
    return { outcome: "recorded" as const, detail: `the reproduction is recorded (test ${action.test_dispatch_id}, red run ${action.run_dispatch_id}); the fix may start`, dispatch_id: action.run_dispatch_id };
  }

  private async startAuthoring(o: Observation, action: Extract<Action, { kind: "dispatch" }>) {
    const { info } = o;
    const doc = (s: string): PriorDocument | null => (o.docs[s] ? { stage: s, version: o.docs[s].version, content: o.docs[s].content } : null);
    const instructions = authoringInstructions({ task: { title: info.title, description: info.description, kind: o.state.kind, request: info.request, flags: info.flags }, requirement: doc("requirement"), plan: doc("plan"), bugAnalysis: doc(BUG_STAGE), changes: this.wf.changes(info.task_id) });
    let started: { dispatch_id: string; platform: string };
    try {
      started = await this.dx.startAuthoring({ task_id: info.task_id, project_root: info.project_root, stage: action.stage, branch: info.branch!, base_branch: info.base_branch, instructions, input_refs: action.inputs, tier: o.tier?.tier });
    } catch (e: any) {
      return { outcome: "blocked" as const, detail: `the test-writing dispatch was refused: ${String(e?.message ?? e)}` };
    }
    try {
      this.wf.setDispatch(info.task_id, started.dispatch_id, "in-flight");
    } catch (e) {
      await this.dx.cancel(started.dispatch_id, "another advance already started a dispatch for this task").catch(() => undefined);
      throw e;
    }
    return { outcome: "dispatched" as const, detail: `started the test-writing session on ${started.platform}, branch ${info.branch} (${action.why})${this.tierNote(o)}`, dispatch_id: started.dispatch_id };
  }

  private async startReview(o: Observation) {
    const { info } = o;
    const doc = (s: string): PriorDocument | null => (o.docs[s] ? { stage: s, version: o.docs[s].version, content: o.docs[s].content } : null);
    try {
      const r = await this.dx.startReview({ task_id: info.task_id, project_root: info.project_root, branch: info.branch!, base_branch: info.base_branch, context: reviewContext(doc("requirement"), doc("plan")) });
      if (!r.started) return { outcome: "blocked" as const, detail: r.report };
      return { outcome: "dispatched" as const, detail: `started the independent AI review on ${r.platform}`, dispatch_id: r.dispatch_id };
    } catch (e: any) {
      return { outcome: "blocked" as const, detail: `the review was refused: ${String(e?.message ?? e)}` };
    }
  }

  private reviewResult(o: Observation, dispatch_id: string) {
    try {
      const r = this.wf.handleReview(o.info.task_id, dispatch_id);
      return { outcome: "reviewed" as const, detail: `${r.action}: ${r.message}`, dispatch_id };
    } catch (e: any) {
      return { outcome: "blocked" as const, detail: `the review result could not be handled: ${String(e?.message ?? e)}`, dispatch_id };
    }
  }

  private async runTests(o: Observation, expectFail: boolean) {
    const { info } = o;
    let started: { dispatch_id: string; command: string };
    try { started = this.dx.startTests(info.task_id, info.project_root, expectFail); }
    catch (e: any) { return { outcome: "blocked" as const, detail: `the test run was refused: ${String(e?.message ?? e)}` }; }
    try {
      this.wf.setDispatch(info.task_id, started.dispatch_id, "in-flight");
    } catch (e) {
      await this.dx.cancel(started.dispatch_id, "another advance already started a dispatch for this task").catch(() => undefined);
      throw e;
    }
    return { outcome: "dispatched" as const, detail: `started the tests: ${started.command}`, dispatch_id: started.dispatch_id };
  }

  private async settle(o: Observation, dispatch_id: string | null, wait: number) {
    const { info } = o;
    if (!dispatch_id) return { outcome: "blocked" as const, detail: "the task is marked in-flight without a dispatch id; fix it with set_dispatch_status" };
    let v: DispatchView;
    try { v = await this.dx.view(dispatch_id, Math.min(MAX_WAIT_SECONDS, Math.max(0, Math.floor(wait)))); }
    catch (e: any) { return { outcome: "blocked" as const, detail: `cannot read dispatch ${dispatch_id}: ${String(e?.message ?? e)}; if it is gone, fix the status with set_dispatch_status` }; }
    if (RUNNING.has(v.status)) return { outcome: "waiting" as const, detail: `dispatch ${v.dispatch_id} is ${v.status}`, dispatch_id: v.dispatch_id };
    if (o.state.review.pending?.dispatch_id === dispatch_id) return { outcome: "reviewed" as const, detail: `the review ${v.dispatch_id} finished; advance again to handle its verdict`, dispatch_id: v.dispatch_id };
    if (v.kind === "coding" || v.kind === "test" || v.kind === "test-authoring") return this.settleWork(info, v);
    const foreign = this.foreign(info, v);
    if (foreign) return { outcome: "blocked" as const, detail: foreign, dispatch_id: v.dispatch_id };
    const warnings = v.secrets_in_output ? [`secret-looking strings appeared in the session's output (${Object.entries(v.secrets_in_output).map(([k, n]) => `${k}: ${n}`).join(", ")}); tell the human`] : [];
    if (v.status === "failed" || v.read_only_violation.length) {
      this.wf.setDispatch(info.task_id, v.dispatch_id, "failed");
      const why = v.read_only_violation.length ? `it changed files although read-only (${v.read_only_violation.slice(0, 5).join(", ")}): untrusted, nothing recorded` : v.error ?? "it failed";
      return { outcome: "dispatch_failed" as const, detail: `dispatch ${v.dispatch_id} failed: ${why}`, dispatch_id: v.dispatch_id, warnings };
    }
    if (!v.artifact?.trim()) {
      this.wf.setDispatch(info.task_id, v.dispatch_id, "failed");
      return { outcome: "dispatch_failed" as const, detail: `dispatch ${v.dispatch_id} completed without a document`, dispatch_id: v.dispatch_id, warnings };
    }
    const rec = this.wf.recordArtifact(info.task_id, v.stage!, v.artifact, v.input_refs, v.skill_version ?? undefined, v.platform);
    this.wf.setDispatch(info.task_id, v.dispatch_id, "completed");
    return { outcome: "recorded" as const, detail: `recorded the ${v.stage} document v${rec.version} from ${v.dispatch_id}`, dispatch_id: v.dispatch_id, artifact: { stage: v.stage!, version: rec.version, path: rec.path }, warnings };
  }

  private settleWork(info: TaskInfo, v: DispatchView) {
    if (v.task_id !== info.task_id) return { outcome: "blocked" as const, detail: `dispatch ${v.dispatch_id} belongs to another task; fix the status with set_dispatch_status`, dispatch_id: v.dispatch_id };
    const warnings = [
      ...(v.secrets_in_output ? [`secret-looking strings appeared in the session's output (${Object.entries(v.secrets_in_output).map(([k, n]) => `${k}: ${n}`).join(", ")}); tell the human`] : []),
      ...(v.facts.scope_violation.length ? [`files outside the plan's scope were changed: ${v.facts.scope_violation.slice(0, 8).join(", ")}; show them to the human`] : []),
    ];
    if (v.kind === "test-authoring") {
      this.wf.setDispatch(info.task_id, v.dispatch_id, v.status === "completed" ? "completed" : "failed");
      if (v.status === "failed") return { outcome: "dispatch_failed" as const, detail: `the test-writing dispatch ${v.dispatch_id} failed: ${v.error ?? "it failed"}`, dispatch_id: v.dispatch_id, warnings };
      return { outcome: "authored" as const, detail: `the test-writing session wrote ${v.facts.frozen_files.length} test file(s): ${v.facts.frozen_files.slice(0, 8).join(", ")}`, dispatch_id: v.dispatch_id, warnings };
    }
    if (v.kind === "test" && v.facts.verdict) {
      this.wf.setDispatch(info.task_id, v.dispatch_id, "completed");
      return { outcome: "tested" as const, detail: `the new tests were run before the code: ${v.facts.verdict}${v.facts.verdict === "red" ? "" : ` (${(v.facts.output_tail ?? "").slice(-300)})`}`, dispatch_id: v.dispatch_id, warnings };
    }
    if (v.kind === "test") {
      this.wf.setDispatch(info.task_id, v.dispatch_id, v.facts.passed ? "completed" : "failed");
      const tail = (v.facts.output_tail ?? "").slice(-300);
      return { outcome: "tested" as const, detail: v.facts.passed ? "the tests passed" : `the tests failed${v.error ? ` (${v.error})` : ""}: ${tail}`, dispatch_id: v.dispatch_id, warnings };
    }
    this.wf.setDispatch(info.task_id, v.dispatch_id, v.status === "completed" ? "completed" : "failed");
    if (v.facts.pr_number) this.wf.linkPr(info.task_id, v.facts.pr_number);
    if (v.status === "failed") return { outcome: "dispatch_failed" as const, detail: `coding dispatch ${v.dispatch_id} failed: ${v.error ?? "it failed"}`, dispatch_id: v.dispatch_id, warnings };
    return { outcome: "coded" as const, detail: `coding dispatch ${v.dispatch_id} finished: ${v.facts.summary ?? "(no summary)"}${v.facts.files_touched.length ? `; changed ${v.facts.files_touched.slice(0, 8).join(", ")}` : ""}`, dispatch_id: v.dispatch_id, warnings };
  }

  private foreign(info: TaskInfo, v: DispatchView): string | null {
    if (v.task_id !== info.task_id || v.kind !== "analysis") return `dispatch ${v.dispatch_id} is not an analysis dispatch of this task; check it, then fix the status with set_dispatch_status`;
    if (v.stage !== info.stage && !(v.stage === BUG_STAGE && info.stage === "implementation")) return `dispatch ${v.dispatch_id} was not started by advance for stage '${info.stage}'; record it with record_stage_artifact or mark it with set_dispatch_status, then advance again`;
    return null;
  }

  private moveOn(o: Observation, target: string, reason: string, needsAttention: boolean) {
    const blocked = this.wf.transitionBlock(o.info.task_id, target);
    if (blocked) return { outcome: "blocked" as const, detail: `the server refuses ${o.info.stage} -> ${target}: ${blocked}` };
    try {
      this.wf.transition(o.info.task_id, target, reason, needsAttention);
    } catch (e: any) {
      return { outcome: "blocked" as const, detail: `the server refuses ${o.info.stage} -> ${target}: ${String(e?.message ?? e)}` };
    }
    return { outcome: "transitioned" as const, detail: `${o.info.stage} -> ${target}` };
  }

  private async lastDispatch(info: TaskInfo, docs: Record<string, ArtifactInfo>): Promise<DispatchView | null> {
    if (!info.dispatch_id) return null;
    let v: DispatchView;
    try { v = await this.dx.view(info.dispatch_id, 0); } catch { return null; }
    const ours = v.stage === info.stage || (v.stage === BUG_STAGE && info.stage === "implementation");
    if (!ours || v.started_at < info.stage_entered_at) return null;
    const doc = docs[v.stage ?? info.stage];
    if (doc && doc.created_at > v.started_at) return null;
    return v;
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
