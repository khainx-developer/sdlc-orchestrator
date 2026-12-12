import { modelFor } from "../../../config/config.js";
import { frozenFilesFrom } from "../stores/dispatch-store.js";
import { requireGitRepo } from "./target.js";
import { codingPrompt } from "./prompt.js";
import { pickPlatform, sessionContext, memberPlan, modelSource, type PlannedMember } from "./context.js";
import { prepareWorkDir } from "./checkout.js";
import { factoryClient } from "./factory-client.js";
import type { StartArgs } from "./runner.js";

export interface CodingSessionArgs {
  task_id: string;
  project_root: string;
  branch: string;
  instructions: string;
  target_files?: string[];
  base_branch?: string | null;
  frozen_from_dispatch?: string;
  scope_check?: "fail";
  retrying?: boolean;
  additional_read_roots?: string[];
  platform?: string;
  override_budget?: boolean;
  model?: string;
  request_metadata?: Record<string, unknown>;
}

export async function startCodingSession(a: CodingSessionArgs) {
  if (/^(main|master)$/.test(a.branch)) throw new Error("refusing to dispatch coding work onto main/master");
  requireGitRepo(a.project_root);
  const retrying = a.retrying ?? false;
  const frozenFiles = a.frozen_from_dispatch ? frozenFilesFrom(a.task_id, a.frozen_from_dispatch) : undefined;
  const workDir = await prepareWorkDir(a.project_root, a.branch, a.task_id, a.base_branch, a.target_files);
  const roots = a.additional_read_roots ?? [];
  const plan = memberPlan(a.project_root, "coding", a, () => ({ platform: pickPlatform("coding", a.project_root, a.platform), model: modelFor(a.project_root, "coding", a.model, { retry: retrying }), source: modelSource(a.project_root, "coding", a.model, retrying) }));
  const build = (mem: PlannedMember): StartArgs => {
    const ctx = sessionContext({ projectRoot: a.project_root, extraReadRoots: roots, taskFiles: a.target_files });
    return {
      workDir: workDir === a.project_root ? undefined : workDir, kind: "coding", overrideBudget: a.override_budget, task_id: a.task_id, platformId: mem.platform, modelSource: mem.source, branch: a.branch, targetFiles: a.target_files, frozenFiles, scopeCheck: a.scope_check,
      requestMetadata: a.request_metadata,
      req: { projectRoot: a.project_root, extraReadRoots: ctx.readRoots, model: mem.model, prompt: codingPrompt({ instructions: a.instructions, projectRoot: workDir, branch: a.branch, readRoots: roots, targetFiles: a.target_files, frozenFiles, learnings: ctx.learnings, knowledge: ctx.knowledge }) },
    };
  };
  const m = await factoryClient.submitSession({ ...build(plan[0]), alternates: plan.slice(1).map((mem) => () => build(mem)) });
  return { dispatch_id: m.dispatch_id, platform: m.platform, branch: a.branch, status: m.status, worktree: m.worktree, frozen_files: frozenFiles ?? [] };
}
