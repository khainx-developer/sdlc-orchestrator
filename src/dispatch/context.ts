import { loadConfig, knowledgeInPrompts, repoInstructionsMax, rolePlatform, type ModelRole } from "../config/config.js";
import { knowledgeIndex } from "../knowledge/index-block.js";
import { learningsText } from "../stores/learnings.js";
import { repoInstructionsText, loadsItself } from "./repo-instructions.js";
import { projectRepos } from "./target.js";

export function pickPlatform(mode: "analysis" | "coding", root: string, explicit?: string, role: ModelRole = mode) {
  return explicit ?? rolePlatform(root, role) ?? loadConfig().default_platform;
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
