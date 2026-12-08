import { readFileSync, existsSync } from "node:fs";
import { join, resolve, isAbsolute } from "node:path";
import { dataDir, normRoot } from "../shared/paths.js";
import type { RestrictionsConfig } from "./restrictions.js";

export type ScopeCheck = "off" | "warn" | "fail";

/** Spending limit per task, in tokens (input + output of finished dispatches) and/or reported USD. Estimated tokens are a lower bound. */
export interface BudgetConfig {
  task_tokens?: number;
  task_cost_usd?: number;
  /** warn (default): the result carries a budget_warning. block: new dispatches for the task are refused once it is over, unless override_budget is passed */
  action?: "warn" | "block";
}

/**
 * Optional lifecycle features (docs/lifecycle-design.md). Every one is off unless turned on, per repo or globally; a repo's own value
 * wins. `deploy` is not designed yet and cannot be set.
 */
export const FEATURE_OPTIONS = ["confluence_pull", "confluence_push", "jira_write", "ci_gate", "pr_feedback", "test_levels", "db_schema"] as const;
export type FeatureOption = (typeof FEATURE_OPTIONS)[number];
export type FeaturesConfig = Partial<Record<FeatureOption, boolean>>;

/** What each option needs before it can be on. `settings` are per-repo fields that must be set; `needs` are options that must be on. */
export const FEATURE_NEEDS: Record<FeatureOption, { settings: ("jira_project" | "confluence_space" | "confluence_root_page")[]; needs: FeatureOption[]; help: string }> = {
  confluence_pull: { settings: ["confluence_space", "confluence_root_page"], needs: [], help: "read Confluence pages into the local copy and use them as context" },
  confluence_push: { settings: [], needs: ["confluence_pull"], help: "push approved local changes and doc-update proposals to Confluence" },
  jira_write: { settings: ["jira_project"], needs: [], help: "create and update backlog stories" },
  ci_gate: { settings: [], needs: [], help: "read the PR's required checks as a gate, with its own retry limit" },
  pr_feedback: { settings: [], needs: [], help: "bring PR review comments (human and Copilot) and Sonar issues into the workflow: the human chooses what is fixed" },
  test_levels: { settings: [], needs: [], help: "label Test Plan tests unit, API or e2e and check coverage by level" },
  db_schema: { settings: [], needs: [], help: "let the agent read the database structure through a database MCP server (read-only login) and propose it as a local knowledge page" },
};

/** Events a hook can listen to. The two `pre_*` events can refuse the step; the others only observe. */
export const HOOK_EVENTS = ["pre_transition", "stage_entered", "task_done", "needs_attention", "stage_approved", "pre_dispatch", "post_dispatch"] as const;
export type HookEvent = (typeof HOOK_EVENTS)[number];
export const BLOCKING_HOOK_EVENTS: readonly HookEvent[] = ["pre_transition", "pre_dispatch"];

/** A command the server runs when an event happens. Set only with the CLI (`sdlc-orchestrator hooks add`), never by the chat agent. */
export interface HookDef {
  /** unique within its scope (global or one repo); used by `hooks remove` and in the log */
  name: string;
  event: HookEvent;
  /** shell command, run in the repo's folder; the event as JSON on stdin and as SDLC_* environment variables */
  command: string;
  /** only for these stages (the stage entered, approved or moved to) or, for dispatch events, these dispatch kinds; default: all */
  stages?: string[];
  /** default 30; a pre_* hook that runs longer is treated as failed */
  timeout_seconds?: number;
}

/**
 * One agent role in its nested form: `"analysis": { "platform": "claude", "model": "claude-sonnet-5-5" }`.
 * Both fields are optional. A field left out inherits (repo, then global, then the flat keys and the default platform);
 * `null` means "use the default": for `platform` that is `default_platform`, for `model` no role model (the repo's model, then the platform's).
 */
export interface RoleConfig {
  platform?: string | null;
  model?: string | null;
}

export interface PlatformOverride {
  command?: string;
  extra_args?: string[];
  /** generic platform only: arg template; {prompt} / {prompt_file} are substituted */
  args?: string[];
  prompt_via?: "stdin" | "arg" | "file";
  model?: string;
  /** the CLI loads the repo's own instructions and skills itself, so dispatch does not inject them (built-in copilot, claude and cursor already do; set it for a generic platform that does) */
  loads_repo_instructions?: boolean;
}

/** How `sdlc-orchestrator autopilot` starts the orchestrator agent for one turn of an unattended run. */
export interface AutopilotConfig {
  /** copilot | claude: use that CLI's built-in invocation. Default: derived from default_platform. */
  platform?: string;
  /** name of the installed orchestrator agent (default "sdlc-orchestrator") */
  agent?: string;
  /** any other CLI: command plus args; {prompt} in args is replaced by the turn's instruction, and without it the instruction goes to stdin */
  command?: string;
  args?: string[];
  /** seconds to wait between rounds (default 20) */
  interval_seconds?: number;
  /** one agent turn is stopped after this many minutes (default 30) */
  tick_timeout_minutes?: number;
  /** turns that may run at once, only for tasks in repos with worktree enabled (default 1) */
  max_concurrent_turns?: number;
}

export interface OrchestratorConfig {
  /** platform used when a dispatch call does not name one */
  default_platform: string;
  /** optional per-mode override, e.g. analysis on one tool, coding on another */
  analysis_platform?: string;
  coding_platform?: string;
  /** per-repo override keyed by absolute project_root */
  projects?: Record<string, { model?: string; branch_pattern?: string; slug?: string; platform?: string; analysis_platform?: string; coding_platform?: string; test_command?: string;
    /** run before the AI code review; "none" turns the check off. Default: detected from the repo (package.json scripts, tsconfig, ruff, go) */
    lint_command?: string;
    typecheck_command?: string;
    /** security pre-pass: audit of the repo's dependencies (default: detected from the lock file) and a static analysis command (default: none); "none" turns one off */
    dependency_audit_command?: string;
    static_analysis_command?: string;
    /** write the failing tests in a separate session first and freeze them (default false) */
    tests_first?: boolean;
    /** what to do when a coding session changes files outside the plan's scope (default "warn") */
    scope_check?: ScopeCheck;
    /** built-in scan of the C# lines a task added for forbidden shapes (throw ex;, async void, blocking on a Task, empty catch, string-built SQL...), run before the AI review. "fail" (default) blocks the review, "warn" reports only, "off" skips. */
    shape_check?: ScopeCheck;
    /** extra paths/globs always allowed by the scope check, e.g. lockfiles */
    scope_allow?: string[];
    /** remove secret-looking strings from prompts sent to the AI CLI (default true) */
    redact_secrets?: boolean;
    /** per-repo spending limit; each field overrides the global budget */
    budget?: BudgetConfig;
    /** what worker sessions on this repo may not touch; lists add to the global ones, switches override them */
    restrictions?: RestrictionsConfig;
    /** cap on characters injected from the repo's own instruction files into analysis prompts (default 12000) */
    repo_instructions_max_chars?: number;
    /** put an index of the project's knowledge pages in worker prompts (default true; nothing is added when the project has no pages) */
    knowledge_in_prompts?: boolean;
    /** give each task its own git worktree so stories can code in parallel (default false: all tasks share the repo checkout). Not for workspaces with child_repos. */
    worktree?: boolean;
    /** end-to-end tests: the command that runs them (it must start from a running stack and exit non-zero on failure) and the folders an e2e session may write to */
    e2e_command?: string;
    e2e_paths?: string[];
    /** shell command run once in a new worktree, e.g. "npm ci" (ignored files such as node_modules are not part of a worktree) */
    worktree_setup?: string;
    /** with worktree on: create each worktree without a full checkout and check out only worktree_sparse_paths plus the plan's target files (default false) */
    worktree_sparse?: boolean;
    /** folders (or files, whose folder is used) always checked out in a sparse worktree, e.g. shared libs and build config */
    worktree_sparse_paths?: string[];
    /** platform for the independent code review of this repo's tasks; default: default_platform, like every other role */
    review_platform?: string;
    /** nested form of the role settings above and below (see RoleConfig); where both are set, the nested one wins */
    triage?: RoleConfig;
    analysis?: RoleConfig;
    coding?: RoleConfig;
    test?: RoleConfig;
    review?: RoleConfig;
    /** model per agent role (see MODEL_ROLES); a role without one uses `model`, then the platform's model, then the CLI's own default */
    triage_model?: string;
    analysis_model?: string;
    coding_model?: string;
    test_model?: string;
    review_model?: string;
    /** model for a coding session after the tests failed once (the task's retry count is above 0); see modelFor */
    retry_model?: string;
    /** commands run at workflow events for this repo, after the global ones */
    hooks?: HookDef[];
    /** lifecycle features for this repo; an entry here (true or false) beats the global one */
    features?: FeaturesConfig;
    /** CI gate: names of the PR checks that count when GitHub marks none as required (docs/lifecycle-design.md, stage D) */
    ci_required_checks?: string[];
    /** PR feedback: people whose review comments may be approved for a fix without extra confirmation (bots are labelled separately) */
    pr_feedback_authors?: string[];
    /** Jira project key whose backlog receives this repo's stories */
    jira_project?: string;
    /** Confluence space key and the id of the page that is the sync root for this repo */
    confluence_space?: string;
    confluence_root_page?: string;
    /** language of documents; only "en" */
    docs_language?: string;
    /** Workspace mode: project_root itself is NOT a git repo; these child directories (relative to project_root, or absolute) are. Branches, coding dispatches and tests run per child repo. */
    child_repos?: string[] }>;
  /** branch name for coding work, e.g. "feature/{key}". Placeholders: {key} (Jira key, else task id), {jira_key}, {task_id}. Default "story/{key}". Per-repo value wins. */
  branch_pattern?: string;
  /** global defaults for the three per-repo settings above; a repo's own value wins */
  tests_first?: boolean;
  scope_check?: ScopeCheck;
  shape_check?: ScopeCheck;
  scope_allow?: string[];
  /** global default for projects.<root>.repo_instructions_max_chars */
  repo_instructions_max_chars?: number;
  /** global default for projects.<root>.knowledge_in_prompts */
  knowledge_in_prompts?: boolean;
  /** global default for projects.<root>.redact_secrets (default true) */
  redact_secrets?: boolean;
  /** extra regex sources for team-specific token formats, removed from prompts like the built-in patterns */
  redact_extra?: string[];
  /** spending limit per task; a repo's own budget overrides it field by field */
  budget?: BudgetConfig;
  /** secret files, commands and sandbox for worker sessions (on by default with a short built-in list) */
  restrictions?: RestrictionsConfig;
  /** commands run at workflow events for every repo, before a repo's own hooks */
  hooks?: HookDef[];
  /** default for repos with no value of their own for a lifecycle feature */
  features?: FeaturesConfig;
  /** global defaults for the nested role settings; a repo's own value wins */
  triage?: RoleConfig;
  analysis?: RoleConfig;
  coding?: RoleConfig;
  test?: RoleConfig;
  review?: RoleConfig;
  /** global default for projects.<root>.review_platform */
  review_platform?: string;
  /** global defaults for projects.<root>.<role>_model; a repo's own value wins */
  triage_model?: string;
  analysis_model?: string;
  coding_model?: string;
  test_model?: string;
  review_model?: string;
  retry_model?: string;
  /** settings for unattended runs (sdlc-orchestrator autopilot); the rules themselves are policy.autonomy */
  autopilot?: AutopilotConfig;
  /** a folder the team shares (usually a git clone): policy.json and learnings/ live there instead of the private data folder. Tasks, documents and dispatches stay local. */
  shared_dir?: string;
  platforms: Record<string, PlatformOverride>;
  dispatch_timeout_minutes: number;
  /** finished dispatch folders (prompt, raw output) older than this are deleted when the dispatch server starts; 0 keeps everything */
  dispatch_retention_days?: number;
  /** directory holding SKILL.md folders; defaults to bundled orchestrator-agent/skills */
  skills_dir?: string;
}

export const DEFAULT_CONFIG: OrchestratorConfig = {
  default_platform: "claude",
  platforms: {},
  dispatch_timeout_minutes: 30,
  dispatch_retention_days: 14,
};

/** Where policy.json and learnings/ live: config.shared_dir when set, else the private data folder. A relative path is taken from the data folder. */
export function teamDir(): string {
  const s = loadConfig().shared_dir;
  return s ? resolve(dataDir(), s) : dataDir();
}

export function loadConfig(): OrchestratorConfig {
  const file = process.env.SDLC_CONFIG ?? join(dataDir(), "config.json");
  if (!existsSync(file)) return DEFAULT_CONFIG;
  const user = JSON.parse(readFileSync(file, "utf8"));
  return { ...DEFAULT_CONFIG, ...user, platforms: { ...DEFAULT_CONFIG.platforms, ...(user.platforms ?? {}) } };
}

type ProjectEntry = NonNullable<OrchestratorConfig["projects"]>[string];

const sameRoot = (a: string, b: string) => normRoot(a) === normRoot(b); // normRoot already folds slashes and drive-letter case
const absChildren = (root: string, e?: ProjectEntry) => (e?.child_repos ?? []).map((c) => normRoot(isAbsolute(c) ? c : resolve(root, c)));

/**
 * The `projects.<root>` entry for a repo, matched regardless of slash/case-of-drive spelling.
 * A child repo of a registered workspace with no entry of its own inherits the workspace's settings (platform, model,
 * branch_pattern, test_command), minus `child_repos` and `slug`, so a task rooted at a child repo behaves like any single-repo task.
 */
export function projectConfig(root: string): ProjectEntry | undefined {
  const projects = loadConfig().projects ?? {};
  const own = Object.entries(projects).find(([k]) => sameRoot(k, root))?.[1];
  if (own) return own;
  const ws = workspaceOf(root);
  const parent = ws && Object.entries(projects).find(([k]) => sameRoot(k, ws))?.[1];
  if (!parent) return undefined;
  const { child_repos: _children, slug: _slug, ...inherited } = parent;
  return inherited;
}

/** The registered workspace root that lists `root` among its child_repos, if any (as spelled in config.json). */
export function workspaceOf(root: string): string | undefined {
  return Object.entries(loadConfig().projects ?? {}).find(([k, v]) => absChildren(k, v).some((c) => sameRoot(c, root)))?.[0];
}

/** Workspace mode: absolute paths of the git child repos under a non-git root ([] = normal single-repo mode). */
export function childRepos(root: string): string[] {
  const entry = Object.entries(loadConfig().projects ?? {}).find(([k]) => sameRoot(k, root));
  return absChildren(root, entry?.[1]);
}

/**
 * Agent roles. Each kind of worker session has one, so a strong model can analyse and a cheaper one can code:
 *   triage    the triage-analysis session that measures a ticket against the repo
 *   analysis  requirement, design, plan, breakdown, bug analysis, knowledge pages
 *   coding    the coding session
 *   test      the test-authoring and the e2e sessions
 *   review    the independent AI code review
 */
export const MODEL_ROLES = ["triage", "analysis", "coding", "test", "review"] as const;
export type ModelRole = (typeof MODEL_ROLES)[number];

/** One setting of one role in one layer (a repo entry or the global config): the nested form first, then the flat key. undefined = not set here. */
function layerValue(e: any, role: ModelRole, field: "platform" | "model"): string | null | undefined {
  const nested = e?.[role]?.[field];
  if (nested !== undefined) return nested;
  const flat = e?.[`${role}_${field}`];
  return flat === undefined ? undefined : flat;
}

/**
 * The platform configured for a role, or undefined when nothing is configured (the caller then uses default_platform).
 * Every role stands alone: its own setting (nested, then flat key), then the repo's flat `platform` (not for review), then the same in the global config.
 * A field that is `null` stops the search and means `default_platform`. A role never follows another one.
 */
export function rolePlatform(root: string, role: ModelRole): string | undefined {
  const cfg = loadConfig();
  const layer = (e: any, repo: boolean): string | null | undefined => {
    const own = layerValue(e, role, "platform");
    if (own !== undefined) return own;
    return repo && role !== "review" ? e?.platform : undefined;
  };
  const repo = layer(projectConfig(root), true);
  const v = repo !== undefined ? repo : layer(cfg, false);
  return v === null ? cfg.default_platform : v || undefined;
}

/** The model set for a role: the repo's value, else the global one. Undefined when none is set (or when a layer says null). */
export function roleModel(root: string, role: ModelRole): string | undefined {
  const own = layerValue(projectConfig(root), role, "model");
  if (own !== undefined) return own || undefined;
  return layerValue(loadConfig(), role, "model") || undefined;
}

/**
 * The model a session starts with. Precedence: the model named on the call, `retry_model` for a coding session that retries failed tests, the role's model (repo, then global), the repo's `model`.
 * Undefined means the platform's model, else the CLI's own default (the platform adapter decides that).
 */
export function modelFor(root: string, role: ModelRole, explicit?: string | null, opts: { retry?: boolean } = {}): string | undefined {
  const retry = opts.retry && role === "coding" ? (projectConfig(root)?.retry_model || loadConfig().retry_model) : undefined;
  return explicit || retry || roleModel(root, role) || projectConfig(root)?.model || undefined;
}

/** What each role would use now and where that comes from, for `model show` and get_repo_settings. */
export function roleModels(root: string): Record<ModelRole, { model: string | null; from: "role (repo)" | "role (global)" | "repo model" | "default" }> {
  const own = projectConfig(root), cfg = loadConfig();
  const out = {} as ReturnType<typeof roleModels>;
  for (const r of MODEL_ROLES) {
    const o = layerValue(own, r, "model"), g = layerValue(cfg, r, "model");
    const fallback = own?.model ? { model: own.model, from: "repo model" as const } : { model: null, from: "default" as const };
    out[r] = o ? { model: o, from: "role (repo)" } : o === null ? fallback : g ? { model: g, from: "role (global)" } : fallback;
  }
  return out;
}

/** Settings for the checks after a write session; the repo's value wins over the global one. */
export function repoSettings(root: string): { tests_first: boolean; scope_check: ScopeCheck; shape_check: ScopeCheck; scope_allow: string[]; test_command: string | null } {
  const cfg = loadConfig();
  const p = projectConfig(root);
  const mode = p?.scope_check ?? cfg.scope_check ?? "warn";
  const shape = p?.shape_check ?? cfg.shape_check ?? "fail";
  return {
    tests_first: p?.tests_first ?? cfg.tests_first ?? false,
    scope_check: ["off", "warn", "fail"].includes(mode) ? mode : "warn",
    shape_check: ["off", "warn", "fail"].includes(shape) ? shape : "fail",
    scope_allow: [...(cfg.scope_allow ?? []), ...(p?.scope_allow ?? [])],
    test_command: p?.test_command ?? null,
  };
}

/** End-to-end settings of a repo. Both must be set before an e2e session can be dispatched. */
export function e2eSettings(root: string): { command: string | null; paths: string[] } {
  const p = projectConfig(root);
  return { command: p?.e2e_command?.trim() || null, paths: p?.e2e_paths ?? [] };
}

/** Authors whose PR review comments are trusted for this repo. Empty = no list: every human is accepted, bots are labelled. */
export function prFeedbackAuthors(root: string): string[] {
  return projectConfig(root)?.pr_feedback_authors ?? [];
}

/** Check names the CI gate counts when GitHub marks none of a PR's checks as required. */
export function ciRequiredChecks(root: string): string[] {
  return projectConfig(root)?.ci_required_checks ?? [];
}

/** Cap on characters of repo instruction files injected into an analysis prompt; the repo's value wins over the global one. */
export function repoInstructionsMax(root: string, fallback = 12_000): number {
  const v = projectConfig(root)?.repo_instructions_max_chars ?? loadConfig().repo_instructions_max_chars;
  return typeof v === "number" && v >= 0 ? v : fallback;
}

/** Whether worker prompts get the knowledge index. On unless the repo's entry or the global setting turns it off. */
export function knowledgeInPrompts(root: string): boolean {
  return (projectConfig(root)?.knowledge_in_prompts ?? loadConfig().knowledge_in_prompts) !== false;
}

/** Worktree switches for a repo. Off unless the repo's entry turns it on. */
export function worktreeSettings(root: string): { enabled: boolean; setup: string | null; sparse: boolean; sparse_paths: string[] } {
  const p = projectConfig(root);
  const enabled = p?.worktree === true;
  return { enabled, setup: p?.worktree_setup ?? null, sparse: enabled && p?.worktree_sparse === true, sparse_paths: p?.worktree_sparse_paths ?? [] };
}

/** Whether a lifecycle feature is on for a repo, why, and what is still missing for it to work. The repo's value wins over the global one; the default is off. */
export function featureState(root: string, option: FeatureOption): { on: boolean; source: "repo" | "global" | "default"; missing: string[] } {
  const p = projectConfig(root);
  const own = p?.features?.[option], glob = loadConfig().features?.[option];
  const on = own ?? glob ?? false;
  const source = own !== undefined ? "repo" : glob !== undefined ? "global" : "default";
  const need = FEATURE_NEEDS[option];
  const missing = on ? [...need.settings.filter((k) => !p?.[k]), ...need.needs.filter((o) => !featureState(root, o).on).map((o) => `option ${o}`)] : [];
  return { on, source, missing };
}

export function featureStates(root: string): Record<FeatureOption, { on: boolean; source: "repo" | "global" | "default"; missing: string[] }> {
  return Object.fromEntries(FEATURE_OPTIONS.map((o) => [o, featureState(root, o)])) as any;
}

/** Secret redaction switches for prompts sent to the AI CLI. On unless switched off for the repo or globally. */
export function redactSettings(root: string): { redact_secrets: boolean; redact_extra: string[] } {
  const cfg = loadConfig();
  return { redact_secrets: projectConfig(root)?.redact_secrets ?? cfg.redact_secrets ?? true, redact_extra: cfg.redact_extra ?? [] };
}

export const DEFAULT_BRANCH_PATTERN = "story/{key}";

/** Branch name for a task: per-repo pattern, else global pattern, else story/{key}. */
export function branchName(t: { task_id: string; project_root: string; linked_refs?: { jira_key?: string } }, patternOverride?: string): string {
  const cfg = loadConfig();
  const proj = projectConfig(t.project_root);
  const pattern = patternOverride ?? proj?.branch_pattern ?? cfg.branch_pattern ?? DEFAULT_BRANCH_PATTERN;
  const jira = t.linked_refs?.jira_key;
  const vars: Record<string, string> = { key: jira ?? t.task_id, jira_key: jira ?? t.task_id, task_id: t.task_id };
  const unknown = [...pattern.matchAll(/\{([^}]*)\}/g)].map((m) => m[1]).filter((n) => !(n in vars));
  if (unknown.length) throw new Error(`branch_pattern '${pattern}' uses unknown placeholder(s): ${unknown.join(", ")} (allowed: key, jira_key, task_id)`);
  if (!/\{(key|jira_key|task_id)\}/.test(pattern)) throw new Error(`branch_pattern '${pattern}' must contain {key}, {jira_key} or {task_id}, or every task would share one branch`);
  const name = pattern.replace(/\{([^}]*)\}/g, (_, n) => vars[n]);
  // a valid, conservative git ref name; never main/master
  if (!/^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/.test(name) || name.includes("..") || name.endsWith(".lock") || /^(main|master)$/.test(name))
    throw new Error(`branch_pattern '${pattern}' gives invalid or protected branch name '${name}'`);
  return name;
}
