import { loadConfig, modelFor } from "../../../config/config.js";
import { analysisPrompt, loadSkill, bundledSkillsDir } from "./prompt.js";
import { skillTier } from "../../../shared/tier.js";
import { pickPlatform, sessionContext, memberPlan, modelSource, taskTierChoice, type PlannedMember } from "./context.js";
import { factoryClient } from "./factory-client.js";
import type { StartArgs } from "./runner.js";

export interface AnalysisSessionArgs {
  task_id: string;
  project_root: string;
  skill: string;
  instructions: string;
  additional_read_roots?: string[];
  platform?: string;
  override_budget?: boolean;
  model?: string;
  request_metadata?: Record<string, unknown>;
  tier?: "small" | "medium" | "large";
  assessment?: boolean;
}

export async function startAnalysisSession(a: AnalysisSessionArgs) {
  const cfg = loadConfig();
  const skill = loadSkill(a.skill, cfg.skills_dir ?? bundledSkillsDir);
  const roots = a.additional_read_roots ?? [];
  const plan = memberPlan({ ...a, tier: a.tier ?? skillTier(a.skill, taskTierChoice(a.task_id)) }, () => ({ platform: pickPlatform(a.platform), model: modelFor(a.project_root, a.model), source: modelSource(a.project_root, a.model) }));
  const build = (mem: PlannedMember): StartArgs => {
    const ctx = sessionContext({ projectRoot: a.project_root, session: "analysis", platformId: mem.platform, extraReadRoots: roots, withRepoInstructions: true });
    return {
      kind: "analysis", mcpSession: "analysis", assessmentSession: a.assessment, overrideBudget: a.override_budget, task_id: a.task_id, platformId: mem.platform, modelSource: mem.source, skill_version: skill.version, repos: ctx.repos, repoInstructions: ctx.repoInstructionsMode,
      requestMetadata: a.request_metadata,
      req: { projectRoot: a.project_root, extraReadRoots: ctx.readRoots, model: mem.model, prompt: analysisPrompt({ skill: a.skill, skillBody: skill.body, instructions: a.instructions, projectRoot: a.project_root, readRoots: roots, decisions: ctx.decisions, learnings: ctx.learnings, knowledge: ctx.knowledge, mcp: ctx.mcp, repoInstructions: ctx.repoInstructions }) },
    };
  };
  const m = await factoryClient.submitSession({ ...build(plan[0]), alternates: plan.slice(1).map((mem) => () => build(mem)) });
  return { dispatch_id: m.dispatch_id, platform: m.platform, skill_version: skill.version, status: m.status };
}
