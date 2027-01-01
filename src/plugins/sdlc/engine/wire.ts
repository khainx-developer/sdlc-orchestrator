import { routingMode, featureState, repoSettings, promptAddendumOn } from "../../../config/config.js";
import type { Workflow } from "../workflow/service.js";
import { parseOpenQuestions } from "../workflow/questions.js";
import { startAnalysisSession } from "../dispatch/analysis-session.js";
import { startTestAuthoringSession } from "../dispatch/test-authoring-session.js";
import { startCodingSession, type CodingSessionArgs } from "../dispatch/coding-session.js";
import { startTestRun } from "../dispatch/test-run.js";
import { WorkflowError } from "../../../shared/errors.js";
import { requireGitRepo } from "../dispatch/target.js";
import { factoryClient } from "../dispatch/factory-client.js";
import { getDispatch, cancelDispatch, detectTestCommand } from "../dispatch/runner.js";
import { dispatchesSince, allDispatches } from "../stores/dispatch-store.js";
import { startedReviews } from "../stores/review-outcomes.js";
import { startReview } from "../dispatch/review-session.js";
import { AUTONOMOUS_PREFIX } from "../workflow/autonomy.js";
import { Engine } from "./engine.js";
import { driveTask, type AutonomyPort, type DriveResult } from "./drive.js";
import { bugFixGuard } from "../workflow/bug.js";
import { ensureAssessment } from "../dispatch/assessment.js";
import { taskAssessment as assessmentView } from "../stores/assessment-store.js";
import { BUG_STAGE, ENGINE_SOURCE, type InputRef } from "./next-action.js";
import type { ArtifactInfo, DispatchPort, DispatchView, GateInfo, PipelineInfo, TaskInfo, WorkflowPort } from "./ports.js";

function workflowPort(wf: Workflow): WorkflowPort {
  return {
    task(task_id): TaskInfo {
      const t = wf.shape(wf.row(task_id));
      return {
        task_id, project_root: t.project_root, title: t.title, description: t.description, kind: t.kind, stage: t.stage,
        stage_entered_at: t.stage_entered_at, terminal: wf.policy().terminal_stages.includes(t.stage), autonomous: t.autonomous,
        parked_reason: t.parked_reason, branch: t.branch, branch_error: t.branch_error ?? null, base_branch: t.base_branch, retry_count: t.retry_count, route: t.route, request: assessmentView(task_id).rewrite.approved, rewrite: assessmentView(task_id).rewrite.status, addendum: promptAddendumOn(t.project_root) ? assessmentView(task_id).prompt_addendum : null, dispatch_id: t.dispatch_id, dispatch_status: t.dispatch_status as TaskInfo["dispatch_status"], flags: t.flags,
      };
    },
    pipeline(task_id): PipelineInfo {
      const p = wf.policy();
      const t = wf.shape(wf.row(task_id));
      const route = t.route ? p.routes[t.route] : null;
      const have = new Set((wf.db.prepare("SELECT DISTINCT stage FROM stage_artifacts WHERE task_id=?").all(task_id) as { stage: string }[]).map((r) => r.stage));
      const stages = route ? p.heavy_pipeline.filter((s) => route.stages.includes(s) || s === t.stage || have.has(s)) : p.heavy_pipeline;
      return { stages, after: p.light_start_stage, max_attempts: p.max_dispatch_retries + 1, max_test_retries: p.max_test_retries, ends: route?.dispatch === "analysis" ? "answer" : "coding", route_tier: route?.tier ?? null };
    },
    routing: (root) => routingMode(root),
    routeTask(task_id, a) {
      const r = wf.routeTask(task_id, a);
      return r ? { route: r.route, tier: r.tier, reasons: r.reasons } : null;
    },
    artifact(task_id, stage): ArtifactInfo | null {
      if (!wf.db.prepare("SELECT 1 FROM stage_artifacts WHERE task_id=? AND stage=?").get(task_id, stage)) return null;
      const a = wf.getArtifact(task_id, stage);
      return { stage, version: a.version, created_at: a.created_at, content: a.content, path: a.path, open_questions: parseOpenQuestions(a.content).map((q) => ({ id: q.id, question: q.question })) };
    },
    acceptSuggestedAnswers: (task_id, stage) => wf.acceptSuggestedAnswers(task_id, stage),
    gates(task_id): GateInfo {
      const t = wf.shape(wf.row(task_id));
      const req = wf.requirementGate(task_id);
      const levels = wf.testLevelsGate(task_id);
      const decisions = wf.decisions.gate(task_id, t.stage);
      return {
        requirement: { state: req.state, problems: req.problems },
        test_levels: { state: levels.state, problems: levels.problems },
        decisions: { state: decisions.state, problems: decisions.problems },
        approval: { required: !!wf.gates.requiredGate(t, t.stage, wf.policy()), approved: wf.gates.isApproved(task_id, t.stage) },
      };
    },
    changes: (task_id) => wf.listChanges(task_id).map((c) => ({ request: c.request, affects: c.affects ?? null })),
    testLevelsOn: (root) => featureState(root, "test_levels").on,
    pendingReview(task_id, since) {
      const handled = new Set(wf.reviewHistory(task_id).map((c) => c.review_dispatch_id));
      return startedReviews(task_id).filter((r) => r.at >= since && !handled.has(r.dispatch_id)).at(-1)?.dispatch_id ?? null;
    },
    reviewFeedback(task_id, afterCoding) {
      const last = wf.reviewHistory(task_id).at(-1);
      if (last?.action !== "retry_coding" || (afterCoding && last.created_at <= afterCoding)) return null;
      return `An independent code review of your change asked for changes. Fix every finding below, keep to the plan's scope, and do not weaken or delete tests.\n\nREVIEW FINDINGS TO FIX:\n${last.findings}`;
    },
    reviewRetries: (task_id) => wf.reviewHistory(task_id).filter((c) => c.action === "retry_coding").length,
    handleReview(task_id, review_dispatch_id) {
      const r = wf.handleReviewResult(task_id, review_dispatch_id);
      return { action: r.action, message: r.message };
    },
    lessonsDue: (task_id) => wf.lessons.due(task_id),
    lessonEvidence: (task_id) => wf.lessons.evidence(task_id),
    markLessonRun: (task_id, dispatch_id) => { wf.lessons.markRun(task_id, dispatch_id); },
    parkLessons: (task_id, dispatch_id, document) => wf.lessons.park(task_id, dispatch_id, document),
    bug(task_id) {
      const b = wf.bugs.view(task_id);
      return b ? { reproduction: b.reproduction, repro_dispatch_id: b.repro_dispatch_id, hotfix: b.hotfix } : null;
    },
    recordReproduction: (task_id, test_dispatch_id, run_dispatch_id) => { wf.bugs.recordReproduction(task_id, { test_dispatch_id, run_dispatch_id }); },
    testsFirst: (root) => repoSettings(root).tests_first,
    setDispatch: (task_id, dispatch_id, status, target_files) => { wf.setDispatch(task_id, dispatch_id, status, target_files); },
    linkPr: (task_id, pr_number) => { wf.updateLinkedRefs(task_id, { pr_number }); },
    overlaps: (task_id, files) => wf.fileOverlaps(task_id, files).map((o) => ({ task_id: o.task_id, same_base: o.same_base, files: o.files })),
    recordArtifact: (task_id, stage, content, refs, skill_version, platform) => wf.recordArtifact(task_id, stage, content, refs, skill_version, platform),
    transitionBlock(task_id, target) {
      const hit = wf.validTransitions(task_id).find((x) => x.stage === target);
      if (!hit) return `policy does not allow a move to ${target}`;
      return hit.allowed ? null : (hit as { blocked_by: string }).blocked_by;
    },
    transition: (task_id, target, reason, needs_attention) => { wf.transition(task_id, target, reason, needs_attention, true); },
  };
}

const metaString = (m: Record<string, unknown> | undefined, key: string) => (typeof m?.[key] === "string" ? (m[key] as string) : null);

function viewOf(m: ReturnType<typeof getDispatch>): DispatchView {
  const ours = metaString(m.request_metadata, "source") === ENGINE_SOURCE;
  const refs = m.request_metadata?.input_refs;
  return {
    dispatch_id: m.dispatch_id, task_id: m.task_id, kind: m.kind, status: m.status, stage: ours ? metaString(m.request_metadata, "stage") : null,
    started_at: m.started_at, error: m.error ?? null, read_only_violation: m.read_only_violation ?? [], secrets_in_output: m.secrets_in_output ?? null,
    input_refs: Array.isArray(refs) ? (refs as InputRef[]) : [], skill_version: m.skill_version ?? null, platform: m.platform, artifact: m.artifact ?? null,
    facts: {
      success: m.success ?? null, summary: m.summary ?? null, needs_clarification: !!m.needs_clarification, question: m.question ?? null, spec_wrong: !!m.spec_wrong, spec_issue: m.spec_issue ?? null,
      frozen_test_violation: m.frozen_test_violation ?? [], scope_violation: m.scope_violation ?? [], files_touched: m.files_touched ?? [], pr_number: m.pr_number ?? null,
      passed: m.passed ?? null, output_tail: m.kind === "test" ? (m.output ?? "").slice(-4000) : null,
      verdict: m.verdict ?? null, frozen_files: m.frozen_files ?? [],
    },
  };
}

function dispatchPortFor(wf: Workflow): DispatchPort {
  return {
  async assess(a) {
    const target = { task_id: a.task_id, project_root: a.project_root, title: a.title, description: a.description };
    const gated = (r: Awaited<ReturnType<typeof ensureAssessment>>) => (promptAddendumOn(a.project_root) ? r : { ...r, prompt_addendum: null });
    const cur = await ensureAssessment(target);
    if (cur.status !== "pending" || !cur.dispatch_id || a.wait_seconds <= 0) return gated(cur);
    await factoryClient.get(cur.dispatch_id, a.wait_seconds);
    return gated(await ensureAssessment(target));
  },
  async startAnalysis(a) {
    const r = await startAnalysisSession({
      task_id: a.task_id, project_root: a.project_root, skill: a.skill, instructions: a.instructions,
      request_metadata: { source: ENGINE_SOURCE, stage: a.stage, input_refs: a.input_refs }, tier: a.tier,
    });
    return { dispatch_id: r.dispatch_id, platform: r.platform, skill_version: r.skill_version };
  },
  async view(dispatch_id, waitSeconds): Promise<DispatchView> {
    if (waitSeconds > 0) await factoryClient.get(dispatch_id, waitSeconds);
    return viewOf(getDispatch(dispatch_id));
  },
  async latest(task_id, kind, since) {
    const hits = allDispatches().filter((m) => m.task_id === task_id && m.kind === kind && m.started_at >= since && !m.rotated_from?.length && !m.superseded_by);
    hits.sort((x, y) => y.started_at.localeCompare(x.started_at));
    return hits[0] ? viewOf(getDispatch(hits[0].dispatch_id)) : null;
  },
  async redRun(task_id, since) {
    const hits = allDispatches().filter((m) => m.task_id === task_id && m.kind === "test" && m.verdict !== undefined && m.started_at >= since);
    hits.sort((x, y) => y.started_at.localeCompare(x.started_at));
    return hits[0] ? viewOf(getDispatch(hits[0].dispatch_id)) : null;
  },
  async startReview(a) {
    const r = await startReview({ task_id: a.task_id, project_root: a.project_root, branch: a.branch, base_branch: a.base_branch ?? undefined, context: a.context, tier: a.tier, plan_files: a.plan_files });
    if (r.status === "precheck_failed") return { started: false, report: `${(r as { report: string }).report}\n${(r as { next: string }).next}` };
    return { started: true, dispatch_id: (r as { dispatch_id: string }).dispatch_id, platform: (r as { platform: string }).platform, report: (r as { independence: string }).independence };
  },
  async startAuthoring(a) {
    const r = await startTestAuthoringSession({
      task_id: a.task_id, project_root: a.project_root, branch: a.branch, base_branch: a.base_branch, instructions: a.instructions,
      request_metadata: { source: ENGINE_SOURCE, stage: a.stage, input_refs: a.input_refs }, tier: a.tier,
    });
    return { dispatch_id: r.dispatch_id, platform: r.platform };
  },
  async startCoding(a) {
    const guard = bugFixGuard(wf, a.task_id, { target_files: a.target_files, frozen_from_dispatch: a.frozen_from ?? undefined });
    const r = await startCodingSession({
      task_id: a.task_id, project_root: a.project_root, branch: a.branch, base_branch: a.base_branch,
      instructions: guard ? `${guard.instructions_prefix}\n\n${a.instructions}` : a.instructions,
      target_files: a.target_files.length ? a.target_files : undefined, frozen_from_dispatch: guard ? guard.frozen_from_dispatch : a.frozen_from ?? undefined, scope_check: guard?.scope_check,
      tier: a.tier, request_metadata: { source: ENGINE_SOURCE, stage: a.stage, input_refs: a.input_refs },
    });
    return { dispatch_id: r.dispatch_id, platform: r.platform };
  },
  testCommand: (root) => detectTestCommand(root),
  startTests(task_id, root, expect_fail) {
    const r = startTestRun(task_id, root, expect_fail);
    return { dispatch_id: r.dispatch_id, command: r.command };
  },
  attempts(task_id, stage, since) {
    return dispatchesSince(since, [task_id]).filter((m) => (m.kind === "analysis" || m.kind === "coding" || m.kind === "test-authoring") && !m.rotated_from?.length && metaString(m.request_metadata, "source") === ENGINE_SOURCE && (metaString(m.request_metadata, "stage") === stage || (stage === "implementation" && metaString(m.request_metadata, "stage") === BUG_STAGE))).length;
  },
  async cancel(dispatch_id, reason) {
    cancelDispatch(dispatch_id, reason);
  },
  };
}

export function createEngine(wf: Workflow): Engine {
  return new Engine(workflowPort(wf), dispatchPortFor(wf));
}

function autonomyPort(wf: Workflow): AutonomyPort {
  return {
    task(task_id) {
      const t = wf.getTask(task_id);
      const pr = Number(t.linked_refs?.pr_number);
      return { title: t.title, stage: t.stage, needs_attention: t.needs_attention, branch: t.branch, pr_number: Number.isFinite(pr) && pr > 0 ? pr : null, parked: !!t.parked_reason };
    },
    answerQuestions: (task_id, stage) => ({ parked: wf.autonomy.answerOpenQuestions(task_id, stage).parked }),
    approve(task_id, stage) {
      const run = wf.getTask(task_id).run_id;
      if (!run) throw new Error(`task ${task_id} is not in an autonomous run`);
      wf.approve(task_id, stage, `${AUTONOMOUS_PREFIX}${run}`);
    },
    park: (task_id, reason, question, suggested) => { wf.autonomy.park(task_id, reason, question, suggested); },
    markReady: (task_id, summary) => { wf.autonomy.markReadyForReview(task_id, summary); },
  };
}

export function createDriver(wf: Workflow): (task_id: string) => Promise<DriveResult> {
  const engine = createEngine(wf);
  const auto = autonomyPort(wf);
  return (task_id) => driveTask(engine, auto, task_id);
}

export type CodingToolArgs = Omit<CodingSessionArgs, "platform" | "scope_check"> & { platform?: string | null; stage?: string };

export async function dispatchCodingTask(wf: Workflow | null, a: CodingToolArgs) {
  if (/^(main|master)$/.test(a.branch)) throw new Error("refusing to dispatch coding work onto main/master");
  requireGitRepo(a.project_root);
  if (!wf) throw new WorkflowError(`unknown task_id '${a.task_id}': no task exists yet. Start with create_task (or find_task), then work the stages in order.`);
  wf.requireImplementationStage(a.task_id);
  const bug = bugFixGuard(wf, a.task_id, a);
  const instructions = bug ? `${bug.instructions_prefix}\n\n${a.instructions}` : a.instructions;
  return startCodingSession({ ...a, instructions, frozen_from_dispatch: bug ? bug.frozen_from_dispatch : a.frozen_from_dispatch, scope_check: bug?.scope_check, platform: a.platform ?? undefined });
}

export async function assessTask(wf: Workflow | null, task_id: string) {
  const t = wf?.getTask(task_id);
  if (!t) throw new WorkflowError(`unknown task '${task_id}'`);
  const r = await ensureAssessment({ task_id: t.task_id, project_root: t.project_root, title: t.title, description: t.description });
  const undecided = r.rewrite.status === "pending";
  if (r.status !== "pending" && r.status !== "none" && !undecided) wf!.routeTask(task_id, { status: r.status, assessment: r.assessment });
  const now = wf!.getTask(task_id);
  const next = r.status === "pending" ? "call assess_task again until the status changes"
    : r.status === "none" ? "this task was created before assessments were required; nothing to do"
    : undecided ? "the user must approve or reject the rewritten request first (get_request_rewrite, decide_request_rewrite); then call assess_task again"
    : `sessions may start for this task, at its stage '${now.stage}'`;
  return { task_id: t.task_id, status: r.status, assessment_id: r.assessment_id, assessment: r.assessment, dispatch_id: r.dispatch_id, route: now.route, stage: now.stage, next };
}
