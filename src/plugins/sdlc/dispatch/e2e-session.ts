import { modelFor, e2eSettings } from "../../../config/config.js";
import { requireGitRepo } from "./target.js";
import { e2ePrompt } from "./prompt.js";
import { pickPlatform, sessionContext, memberPlan, modelSource, type PlannedMember } from "./context.js";
import { prepareWorkDir } from "./checkout.js";
import { factoryClient } from "./factory-client.js";
import type { StartArgs } from "./runner.js";

export interface E2eSessionArgs {
  task_id: string;
  project_root: string;
  branch: string;
  instructions: string;
  base_branch?: string | null;
  additional_read_roots?: string[];
  platform?: string | null;
  override_budget?: boolean;
  model?: string;
}

export async function startE2eSession(a: E2eSessionArgs) {
  if (/^(main|master)$/.test(a.branch)) throw new Error("refusing to dispatch work onto main/master");
  requireGitRepo(a.project_root);
  const e2e = e2eSettings(a.project_root);
  if (!e2e.command || !e2e.paths.length) throw new Error(`e2e is not set up for ${a.project_root}: set both e2e_command and e2e_paths (sdlc-orchestrator config set e2e_command "<cmd>" --repo <path>; config set e2e_paths "e2e" --repo <path>).`);
  const workDir = await prepareWorkDir(a.project_root, a.branch, a.task_id, a.base_branch, e2e.paths);
  const roots = a.additional_read_roots ?? [];
  const plan = memberPlan(a, () => ({ platform: pickPlatform(a.platform), model: modelFor(a.project_root, a.model), source: modelSource(a.project_root, a.model) }));
  const build = (mem: PlannedMember): StartArgs => {
    const ctx = sessionContext({ projectRoot: a.project_root, session: "e2e", extraReadRoots: roots });
    return {
      workDir: workDir === a.project_root ? undefined : workDir, kind: "e2e", mcpSession: "e2e", overrideBudget: a.override_budget, task_id: a.task_id, platformId: mem.platform, modelSource: mem.source, branch: a.branch, e2ePaths: e2e.paths, e2eCommand: e2e.command!,
      req: { projectRoot: a.project_root, extraReadRoots: ctx.readRoots, model: mem.model, prompt: e2ePrompt({ instructions: a.instructions, projectRoot: workDir, branch: a.branch, readRoots: roots, e2ePaths: e2e.paths, e2eCommand: e2e.command!, decisions: ctx.decisions, learnings: ctx.learnings, knowledge: ctx.knowledge, mcp: ctx.mcp }) },
    };
  };
  const m = await factoryClient.submitSession({ ...build(plan[0]), alternates: plan.slice(1).map((mem) => () => build(mem)) });
  return { dispatch_id: m.dispatch_id, platform: m.platform, branch: a.branch, status: m.status, worktree: m.worktree, e2e_paths: e2e.paths };
}
