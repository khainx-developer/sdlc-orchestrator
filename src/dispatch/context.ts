import { nextGroupStart } from "../stores/group-cursor.js";
import { loadConfig, knowledgeInPrompts, repoInstructionsMax, rolePlatform, roleGroup, roleModels, type ModelRole, type GroupMember, type ResolvedGroup } from "../config/config.js";
import { knowledgeIndex } from "../stores/knowledge-index.js";
import { learningsText } from "../stores/learnings.js";
import { repoInstructionsText, loadsItself } from "./repo-instructions.js";
import { projectRepos } from "./target.js";

export function pickPlatform(mode: "analysis" | "coding", root: string, explicit?: string, role: ModelRole = mode) {
  return explicit ?? rolePlatform(root, role) ?? loadConfig().default_platform;
}

export interface PlannedMember extends GroupMember {
  source?: string;
}

export function modelSource(root: string, role: ModelRole, explicitModel?: string | null, retry = false): string | undefined {
  if (explicitModel) return "named on the call";
  if (retry && role === "coding") return "retry_model";
  const r = roleModels(root)[role];
  return r.model ? r.from : undefined;
}

export function orderedMembers(group: ResolvedGroup): GroupMember[] {
  const start = group.strategy === "rotate" ? nextGroupStart(group.name, group.members.length) : 0;
  return [...group.members.slice(start), ...group.members.slice(0, start)];
}

export function memberPlan(root: string, role: ModelRole, explicit: { platform?: string | null; model?: string | null }, single: () => PlannedMember): PlannedMember[] {
  const group = explicit.platform || explicit.model ? undefined : roleGroup(root, role);
  return group ? orderedMembers(group).map((m) => ({ ...m, source: `model group '${group.name}'` })) : [single()];
}

export function knowledgeFor(projectRoot: string, taskFiles: string[] = []): { text: string | null; roots: string[] } {
  if (!knowledgeInPrompts(projectRoot)) return { text: null, roots: [] };
  const k = knowledgeIndex(projectRoot, taskFiles);
  return k ? { text: k.text, roots: [k.dir] } : { text: null, roots: [] };
}

export interface SessionContext {
  learnings: string | null;
  knowledge: string | null;
  readRoots: string[];
  repoInstructions: string | null;
  repos: string[];
  repoInstructionsMode?: "native" | "injected" | "none";
}

export function sessionContext(a: { projectRoot: string; platformId?: string; extraReadRoots?: string[]; taskFiles?: string[]; withRepoInstructions?: boolean }): SessionContext {
  const kn = knowledgeFor(a.projectRoot, a.taskFiles ?? []);
  const repos = projectRepos(a.projectRoot);
  const repoInstructions = a.withRepoInstructions ? repoInstructionsText(a.projectRoot, repoInstructionsMax(a.projectRoot), repos, a.platformId) : null;
  return {
    learnings: learningsText(a.projectRoot),
    knowledge: kn.text,
    readRoots: [...(a.extraReadRoots ?? []), ...kn.roots],
    repoInstructions,
    repos,
    repoInstructionsMode: !a.withRepoInstructions ? undefined : repoInstructions ? "injected" : repos.length === 1 && repos[0] === a.projectRoot && loadsItself(a.platformId) ? "native" : "none",
  };
}
