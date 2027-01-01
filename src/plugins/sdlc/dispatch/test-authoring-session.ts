import { modelFor } from "../../../config/config.js";
import { requireGitRepo } from "./target.js";
import { testAuthoringPrompt } from "./prompt.js";
import { pickPlatform, sessionContext, memberPlan, modelSource, type PlannedMember } from "./context.js";
import { prepareWorkDir } from "./checkout.js";
import { factoryClient } from "./factory-client.js";
import type { StartArgs } from "./runner.js";

export interface TestAuthoringSessionArgs {
  task_id: string;
  project_root: string;
  branch: string;
  instructions: string;
  base_branch?: string | null;
  test_paths?: string[];
  additional_read_roots?: string[];
  platform?: string | null;
  override_budget?: boolean;
  model?: string;
  request_metadata?: Record<string, unknown>;
  tier?: "small" | "medium" | "large";
}

export async function startTestAuthoringSession(a: TestAuthoringSessionArgs) {
  if (/^(main|master)$/.test(a.branch)) throw new Error("refusing to dispatch work onto main/master");
  requireGitRepo(a.project_root);
  const workDir = await prepareWorkDir(a.project_root, a.branch, a.task_id, a.base_branch, a.test_paths);
  const roots = a.additional_read_roots ?? [];
  const plan = memberPlan(a, () => ({ platform: pickPlatform(a.platform), model: modelFor(a.project_root, a.model), source: modelSource(a.project_root, a.model) }));
  const build = (mem: PlannedMember): StartArgs => {
    const ctx = sessionContext({ projectRoot: a.project_root, session: "test", extraReadRoots: roots });
    return {
      workDir: workDir === a.project_root ? undefined : workDir, kind: "test-authoring", mcpSession: "test", overrideBudget: a.override_budget, task_id: a.task_id, platformId: mem.platform, modelSource: mem.source, branch: a.branch, testPaths: a.test_paths,
      requestMetadata: a.request_metadata,
      req: { projectRoot: a.project_root, extraReadRoots: ctx.readRoots, model: mem.model, prompt: testAuthoringPrompt({ instructions: a.instructions, projectRoot: workDir, branch: a.branch, readRoots: roots, testPaths: a.test_paths, decisions: ctx.decisions, learnings: ctx.learnings, knowledge: ctx.knowledge, mcp: ctx.mcp }) },
    };
  };
  const m = await factoryClient.submitSession({ ...build(plan[0]), alternates: plan.slice(1).map((mem) => () => build(mem)) });
  return { dispatch_id: m.dispatch_id, platform: m.platform, branch: a.branch, status: m.status, worktree: m.worktree };
}
