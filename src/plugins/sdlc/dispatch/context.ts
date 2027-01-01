import { rotatedOrder, resolvePlatform } from "../../../ai-factory-core/client.js";
import { lastTier, lastTierChoice } from "../stores/assessment-store.js";
import type { TierChoice } from "../../../shared/tier.js";
import { loadConfig, knowledgeInPrompts, repoInstructionsMax, projectConfig, tierGroup, type ModelTier, type GroupMember, type ResolvedGroup } from "../../../config/config.js";
import { mcpNotes, type McpSession } from "../../../config/project-mcp.js";
import { knowledgeIndex } from "../stores/knowledge-index.js";
import { decisionsText } from "../stores/decisions.js";
import { learningsText } from "../stores/learnings.js";
import { repoInstructionsText, loadsItself } from "./repo-instructions.js";
import { projectRepos } from "./target.js";

export function pickPlatform(explicit?: string | null) {
  return explicit || loadConfig().default_platform;
}

export interface PlannedMember extends GroupMember {
  source?: string;
}

export function modelSource(root: string, explicitModel?: string | null): string | undefined {
  if (explicitModel) return "named on the call";
  return projectConfig(root)?.model ? "repo model" : undefined;
}

export function orderedMembers(group: ResolvedGroup): GroupMember[] {
  return rotatedOrder(group.name, group.strategy, group.members);
}

export function taskTier(task_id: string | undefined): ModelTier {
  return (task_id ? lastTier(task_id) : undefined) ?? "large";
}

export function taskTierChoice(task_id: string | undefined): TierChoice | null {
  return (task_id ? lastTierChoice(task_id) : undefined) ?? null;
}

export function memberPlan(explicit: { task_id?: string; platform?: string | null; model?: string | null; tier?: ModelTier }, single: () => PlannedMember): PlannedMember[] {
  const group = explicit.platform || explicit.model ? undefined : tierGroup(explicit.tier ?? taskTier(explicit.task_id));
  return group ? orderedMembers(group).map((m) => ({ ...m, source: `model group '${group.name}'` })) : [single()];
}

export function knowledgeFor(projectRoot: string, taskFiles: string[] = []): { text: string | null; roots: string[] } {
  if (!knowledgeInPrompts(projectRoot)) return { text: null, roots: [] };
  const k = knowledgeIndex(projectRoot, taskFiles);
  return k ? { text: k.text, roots: [k.dir] } : { text: null, roots: [] };
}

export interface SessionContext {
  decisions: string | null;
  learnings: string | null;
  knowledge: string | null;
  readRoots: string[];
  repoInstructions: string | null;
  repos: string[];
  mcp: string | null;
  repoInstructionsMode?: "native" | "injected" | "none";
}

export function sessionContext(a: { projectRoot: string; session?: McpSession; platformId?: string; extraReadRoots?: string[]; taskFiles?: string[]; withRepoInstructions?: boolean }): SessionContext {
  const kn = knowledgeFor(a.projectRoot, a.taskFiles ?? []);
  const repos = projectRepos(a.projectRoot);
  const notes = a.session ? mcpNotes(a.projectRoot, a.session) : null;
  const repoInstructions = a.withRepoInstructions ? repoInstructionsText(a.projectRoot, repoInstructionsMax(a.projectRoot), repos, a.platformId) : null;
  return {
    decisions: decisionsText(a.projectRoot),
    learnings: learningsText(a.projectRoot),
    knowledge: kn.text,
    readRoots: [...(a.extraReadRoots ?? []), ...kn.roots],
    repoInstructions,
    repos,
    mcp: notes && resolvePlatform(a.platformId ?? loadConfig().default_platform, loadConfig().platforms ?? {}).platform.passesProjectMcp ? notes : null,
    repoInstructionsMode: !a.withRepoInstructions ? undefined : repoInstructions ? "injected" : repos.length === 1 && repos[0] === a.projectRoot && loadsItself(a.platformId) ? "native" : "none",
  };
}
