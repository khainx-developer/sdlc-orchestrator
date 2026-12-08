import { loadConfig, knowledgeInPrompts, repoInstructionsMax, rolePlatform, type ModelRole } from "../config/config.js";
import { knowledgeIndex } from "../knowledge/index-block.js";
import { learningsText } from "../stores/learnings.js";
import { repoInstructionsText, loadsItself } from "./repo-instructions.js";
import { projectRepos } from "./target.js";

/**
 * Precedence: explicit tool arg > the role's platform (nested `analysis.platform`, flat `analysis_platform`, repo then global; see rolePlatform) > default_platform.
 * `role` defaults to the mode's own role; triage and test sessions pass theirs so they can be routed on their own.
 */
export function pickPlatform(mode: "analysis" | "coding", root: string, explicit?: string, role: ModelRole = mode) {
  return explicit ?? rolePlatform(root, role) ?? loadConfig().default_platform;
}

/** The knowledge index for a worker prompt, plus the folder to add to its read-only roots. Empty when switched off or when there are no pages. */
export function knowledgeFor(projectRoot: string, taskFiles: string[] = []): { text: string | null; roots: string[] } {
  if (!knowledgeInPrompts(projectRoot)) return { text: null, roots: [] };
  const k = knowledgeIndex(projectRoot, taskFiles);
  return k ? { text: k.text, roots: [k.dir] } : { text: null, roots: [] };
}

export interface SessionContext {
  learnings: string | null;
  /** knowledge index text for the prompt */
  knowledge: string | null;
  /** read-only roots to add for the session: the knowledge folder, after the caller's own */
  readRoots: string[];
  /** the repo's own instruction files (analysis only; null when the platform's CLI loads them itself) */
  repoInstructions: string | null;
  /** the repos an analysis session is checked against (a workspace has several) */
  repos: string[];
  /** how repo instructions reach the session (analysis only): see DispatchMeta.repo_instructions */
  repoInstructionsMode?: "native" | "injected" | "none";
}

/**
 * Everything a worker prompt carries besides its own task text: learnings, the knowledge index and, for analysis
 * sessions, the repo's instructions. One place, so every session kind gets the same context rules.
 */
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
