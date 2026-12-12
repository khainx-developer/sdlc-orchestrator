import { featureState } from "../../../config/config.js";
import type { Workflow } from "../workflow/service.js";
import { parseOpenQuestions } from "../workflow/questions.js";
import { startAnalysisSession } from "../dispatch/analysis-session.js";
import { factoryClient } from "../dispatch/factory-client.js";
import { getDispatch, cancelDispatch } from "../dispatch/runner.js";
import { dispatchesSince } from "../stores/dispatch-store.js";
import { Engine } from "./engine.js";
import { ENGINE_SOURCE, type InputRef } from "./next-action.js";
import type { ArtifactInfo, DispatchPort, DispatchView, GateInfo, PipelineInfo, TaskInfo, WorkflowPort } from "./ports.js";

function workflowPort(wf: Workflow): WorkflowPort {
  return {
    task(task_id): TaskInfo {
      const t = wf.shape(wf.row(task_id));
      return {
        task_id, project_root: t.project_root, title: t.title, description: t.description, kind: t.kind, stage: t.stage,
        stage_entered_at: t.stage_entered_at, terminal: wf.policy().terminal_stages.includes(t.stage), autonomous: t.autonomous,
        parked_reason: t.parked_reason, dispatch_id: t.dispatch_id, dispatch_status: t.dispatch_status as TaskInfo["dispatch_status"], flags: t.flags,
      };
    },
    pipeline(): PipelineInfo {
      const p = wf.policy();
      return { stages: p.heavy_pipeline, after: p.light_start_stage, max_attempts: p.max_dispatch_retries + 1 };
    },
    artifact(task_id, stage): ArtifactInfo | null {
      if (!wf.db.prepare("SELECT 1 FROM stage_artifacts WHERE task_id=? AND stage=?").get(task_id, stage)) return null;
      const a = wf.getArtifact(task_id, stage);
      return { stage, version: a.version, created_at: a.created_at, content: a.content, path: a.path, open_questions: parseOpenQuestions(a.content).map((q) => ({ id: q.id, question: q.question })) };
    },
    gates(task_id): GateInfo {
      const t = wf.shape(wf.row(task_id));
      const req = wf.requirementGate(task_id);
      const levels = wf.testLevelsGate(task_id);
      return {
        requirement: { state: req.state, problems: req.problems },
        test_levels: { state: levels.state, problems: levels.problems },
        approval: { required: !!wf.gates.requiredGate(t, t.stage, wf.policy()), approved: wf.gates.isApproved(task_id, t.stage) },
      };
    },
    changes: (task_id) => wf.listChanges(task_id).map((c) => ({ request: c.request, affects: c.affects ?? null })),
    testLevelsOn: (root) => featureState(root, "test_levels").on,
    setDispatch: (task_id, dispatch_id, status) => { wf.setDispatch(task_id, dispatch_id, status); },
    recordArtifact: (task_id, stage, content, refs, skill_version, platform) => wf.recordArtifact(task_id, stage, content, refs, skill_version, platform),
    transitionBlock(task_id, target) {
      const hit = wf.validTransitions(task_id).find((x) => x.stage === target);
      if (!hit) return `policy does not allow a move to ${target}`;
      return hit.allowed ? null : (hit as { blocked_by: string }).blocked_by;
    },
    transition: (task_id, target, reason) => { wf.transition(task_id, target, reason, false, true); },
  };
}

const metaString = (m: Record<string, unknown> | undefined, key: string) => (typeof m?.[key] === "string" ? (m[key] as string) : null);

const dispatchPort: DispatchPort = {
  async startAnalysis(a) {
    const r = await startAnalysisSession({
      task_id: a.task_id, project_root: a.project_root, skill: a.skill, instructions: a.instructions,
      request_metadata: { source: ENGINE_SOURCE, stage: a.stage, input_refs: a.input_refs },
    });
    return { dispatch_id: r.dispatch_id, platform: r.platform, skill_version: r.skill_version };
  },
  async view(dispatch_id, waitSeconds): Promise<DispatchView> {
    if (waitSeconds > 0) await factoryClient.get(dispatch_id, waitSeconds);
    const m = getDispatch(dispatch_id);
    const ours = metaString(m.request_metadata, "source") === ENGINE_SOURCE;
    const refs = m.request_metadata?.input_refs;
    return {
      dispatch_id: m.dispatch_id, task_id: m.task_id, kind: m.kind, status: m.status, stage: ours ? metaString(m.request_metadata, "stage") : null,
      started_at: m.started_at, error: m.error ?? null, read_only_violation: m.read_only_violation ?? [], secrets_in_output: m.secrets_in_output ?? null,
      input_refs: Array.isArray(refs) ? (refs as InputRef[]) : [], skill_version: m.skill_version ?? null, platform: m.platform, artifact: m.artifact ?? null,
    };
  },
  attempts(task_id, stage, since) {
    return dispatchesSince(since, [task_id]).filter((m) => m.kind === "analysis" && !m.rotated_from?.length && metaString(m.request_metadata, "source") === ENGINE_SOURCE && metaString(m.request_metadata, "stage") === stage).length;
  },
  async cancel(dispatch_id, reason) {
    cancelDispatch(dispatch_id, reason);
  },
};

export function createEngine(wf: Workflow): Engine {
  return new Engine(workflowPort(wf), dispatchPort);
}
