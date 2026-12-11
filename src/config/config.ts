import { readFileSync, existsSync } from "node:fs";
import { join, resolve, isAbsolute } from "node:path";
import { dataDir, normRoot } from "../shared/paths.js";
import { redactSecrets } from "./redact.js";
import type { RestrictionsConfig } from "./restrictions.js";

export type ScopeCheck = "off" | "warn" | "fail";

export interface BudgetConfig {
  task_tokens?: number;
  task_cost_usd?: number;
  action?: "warn" | "block";
}

export const TICKET_SOURCES = ["jira", "github"] as const;
export type TicketSource = (typeof TICKET_SOURCES)[number];

export const FEATURE_OPTIONS = ["confluence_pull", "confluence_push", "jira_write", "ci_gate", "pr_feedback", "test_levels", "db_schema"] as const;
export type FeatureOption = (typeof FEATURE_OPTIONS)[number];
export type FeaturesConfig = Partial<Record<FeatureOption, boolean>>;

export const FEATURE_NEEDS: Record<FeatureOption, { settings: ("jira_project" | "confluence_space" | "confluence_root_page")[]; needs: FeatureOption[]; help: string }> = {
  confluence_pull: { settings: ["confluence_space", "confluence_root_page"], needs: [], help: "read Confluence pages into the local copy and use them as context" },
  confluence_push: { settings: [], needs: ["confluence_pull"], help: "push approved local changes and doc-update proposals to Confluence" },
  jira_write: { settings: ["jira_project"], needs: [], help: "create and update backlog stories" },
  ci_gate: { settings: [], needs: [], help: "read the PR's required checks as a gate, with its own retry limit" },
  pr_feedback: { settings: [], needs: [], help: "bring PR review comments (human and Copilot) and Sonar issues into the workflow: the human chooses what is fixed" },
  test_levels: { settings: [], needs: [], help: "label Test Plan tests unit, API or e2e and check coverage by level" },
  db_schema: { settings: [], needs: [], help: "let the agent read the database structure through a database MCP server (read-only login) and propose it as a local knowledge page" },
};

export const HOOK_EVENTS = ["pre_transition", "stage_entered", "task_done", "needs_attention", "stage_approved", "pre_dispatch", "post_dispatch"] as const;
export type HookEvent = (typeof HOOK_EVENTS)[number];
export const BLOCKING_HOOK_EVENTS: readonly HookEvent[] = ["pre_transition", "pre_dispatch"];

export interface HookDef {
  name: string;
  event: HookEvent;
  command: string;
  stages?: string[];
  timeout_seconds?: number;
}

export interface RoleConfig {
  platform?: string | null;
  model?: string | null;
  model_group?: string | null;
}

export interface GroupMember {
  platform: string;
  model?: string;
}

export const GROUP_STRATEGIES = ["sequence", "rotate"] as const;
export type GroupStrategy = (typeof GROUP_STRATEGIES)[number];
export type GroupDef = GroupMember[] | { strategy?: GroupStrategy; members: GroupMember[] };
export interface ResolvedGroup { name: string; members: GroupMember[]; strategy: GroupStrategy }

export function normalizeGroup(name: string, def: GroupDef | undefined): ResolvedGroup | undefined {
  if (!def) return undefined;
  const members = Array.isArray(def) ? def : def.members;
  if (!members?.length) return undefined;
  return { name, members, strategy: !Array.isArray(def) && def.strategy === "rotate" ? "rotate" : "sequence" };
}

export interface PlatformOverride {
  command?: string;
  extra_args?: string[];
  args?: string[];
  prompt_via?: "stdin" | "arg" | "file";
  model?: string;
  loads_repo_instructions?: boolean;
  limit_patterns?: string[];
  mcp_client?: boolean;
}

export interface AutopilotConfig {
  platform?: string;
  agent?: string;
  command?: string;
  args?: string[];
  interval_seconds?: number;
  tick_timeout_minutes?: number;
  max_concurrent_turns?: number;
}

export interface OrchestratorConfig {
  default_platform: string;
  analysis_platform?: string;
  coding_platform?: string;
  projects?: Record<string, { model?: string; branch_pattern?: string; slug?: string; platform?: string; analysis_platform?: string; coding_platform?: string; test_command?: string;
    lint_command?: string;
    typecheck_command?: string;
    dependency_audit_command?: string;
    static_analysis_command?: string;
    tests_first?: boolean;
    scope_check?: ScopeCheck;
    shape_check?: ScopeCheck;
    scope_allow?: string[];
    redact_secrets?: boolean;
    budget?: BudgetConfig;
    restrictions?: RestrictionsConfig;
    require_model?: boolean;
    repo_instructions_max_chars?: number;
    knowledge_in_prompts?: boolean;
    worktree?: boolean;
    e2e_command?: string;
    e2e_paths?: string[];
    worktree_setup?: string;
    worktree_sparse?: boolean;
    worktree_sparse_paths?: string[];
    verify_url?: string;
    verify_start_command?: string;
    verify_headed?: boolean;
    verify_handover_timeout?: number;
    review_platform?: string;
    triage?: RoleConfig;
    analysis?: RoleConfig;
    coding?: RoleConfig;
    test?: RoleConfig;
    review?: RoleConfig;
    triage_model?: string;
    analysis_model?: string;
    coding_model?: string;
    test_model?: string;
    review_model?: string;
    retry_model?: string;
    hooks?: HookDef[];
    features?: FeaturesConfig;
    ci_required_checks?: string[];
    pr_feedback_authors?: string[];
    jira_project?: string;
    ticket_source?: TicketSource;
    confluence_space?: string;
    confluence_root_page?: string;
    docs_language?: string;
    child_repos?: string[] }>;
  branch_pattern?: string;
  ticket_source?: TicketSource;
  tests_first?: boolean;
  scope_check?: ScopeCheck;
  shape_check?: ScopeCheck;
  scope_allow?: string[];
  repo_instructions_max_chars?: number;
  knowledge_in_prompts?: boolean;
  redact_secrets?: boolean;
  redact_extra?: string[];
  budget?: BudgetConfig;
  restrictions?: RestrictionsConfig;
  require_model?: boolean;
  hooks?: HookDef[];
  features?: FeaturesConfig;
  triage?: RoleConfig;
  analysis?: RoleConfig;
  coding?: RoleConfig;
  test?: RoleConfig;
  review?: RoleConfig;
  review_platform?: string;
  triage_model?: string;
  analysis_model?: string;
  coding_model?: string;
  test_model?: string;
  review_model?: string;
  retry_model?: string;
  autopilot?: AutopilotConfig;
  shared_dir?: string;
  platforms: Record<string, PlatformOverride>;
  model_groups?: Record<string, GroupDef>;
  dispatch_timeout_minutes: number;
  dispatch_retention_days?: number;
  skills_dir?: string;
}

export const DEFAULT_CONFIG: OrchestratorConfig = {
  default_platform: "claude",
  platforms: {},
  dispatch_timeout_minutes: 30,
  dispatch_retention_days: 14,
};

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

export function workspaceOf(root: string): string | undefined {
  return Object.entries(loadConfig().projects ?? {}).find(([k, v]) => absChildren(k, v).some((c) => sameRoot(c, root)))?.[0];
}

export function childRepos(root: string): string[] {
  const entry = Object.entries(loadConfig().projects ?? {}).find(([k]) => sameRoot(k, root));
  return absChildren(root, entry?.[1]);
}

export const MODEL_ROLES = ["triage", "analysis", "coding", "test", "review"] as const;
export type ModelRole = (typeof MODEL_ROLES)[number];
export const GROUP_ROLES = ["triage", "analysis", "coding", "test", "review"] as const;
export type GroupRole = (typeof GROUP_ROLES)[number];

function layerValue(e: any, role: ModelRole, field: "platform" | "model" | "model_group"): string | null | undefined {
  const nested = e?.[role]?.[field];
  if (nested !== undefined) return nested;
  const flat = e?.[`${role}_${field}`];
  return flat === undefined ? undefined : flat;
}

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

export function roleModel(root: string, role: ModelRole): string | undefined {
  const own = layerValue(projectConfig(root), role, "model");
  if (own !== undefined) return own || undefined;
  return layerValue(loadConfig(), role, "model") || undefined;
}

export function roleGroup(root: string, role: ModelRole): ResolvedGroup | undefined {
  const cfg = loadConfig();
  const repo = projectConfig(root);
  const repoGroup = layerValue(repo, role, "model_group");
  const repoOwnsRole = layerValue(repo, role, "platform") !== undefined || layerValue(repo, role, "model") !== undefined || (role !== "review" && !!repo?.platform);
  const name = repoGroup !== undefined ? repoGroup : repoOwnsRole ? undefined : layerValue(cfg, role, "model_group");
  if (!name) return undefined;
  const group = normalizeGroup(name, cfg.model_groups?.[name]);
  if (!group) throw new Error(`${role} uses model group '${name}', which is not defined (sdlc-orchestrator groups list)`);
  return group;
}

export function roleGroups(root: string): Partial<Record<GroupRole, ResolvedGroup>> {
  const out: Partial<Record<GroupRole, ResolvedGroup>> = {};
  for (const r of GROUP_ROLES) { const g = roleGroup(root, r); if (g) out[r] = g; }
  return out;
}

export function rolesWithoutModel(root: string): ModelRole[] {
  const cfg = loadConfig();
  const models = roleModels(root);
  return MODEL_ROLES.filter((r) => {
    try { if (roleGroup(root, r)) return false; } catch { return false; }
    if (models[r].model) return false;
    return !cfg.platforms?.[rolePlatform(root, r) ?? cfg.default_platform]?.model;
  });
}

export function requireModel(root: string): boolean {
  return (projectConfig(root)?.require_model ?? loadConfig().require_model) !== false;
}

export function modelFor(root: string, role: ModelRole, explicit?: string | null, opts: { retry?: boolean } = {}): string | undefined {
  const retry = opts.retry && role === "coding" ? (projectConfig(root)?.retry_model || loadConfig().retry_model) : undefined;
  return explicit || retry || roleModel(root, role) || projectConfig(root)?.model || undefined;
}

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

export function e2eSettings(root: string): { command: string | null; paths: string[] } {
  const p = projectConfig(root);
  return { command: p?.e2e_command?.trim() || null, paths: p?.e2e_paths ?? [] };
}

export interface VerifySettings {
  url: string | null;
  start_command: string | null;
  headed: boolean;
  handover_timeout_minutes: number;
  ready: boolean;
}

export function verifySettings(root: string): VerifySettings {
  const p = projectConfig(root);
  const url = p?.verify_url?.trim() || null;
  const start_command = p?.verify_start_command?.trim() || null;
  const headed = p?.verify_headed !== false;
  let handover_timeout_minutes = p?.verify_handover_timeout ?? 30;
  if (!Number.isFinite(handover_timeout_minutes) || handover_timeout_minutes <= 0) handover_timeout_minutes = 30;
  return { url, start_command, headed, handover_timeout_minutes, ready: !!url };
}

export function verifySettingsView(root: string): VerifySettings {
  const s = verifySettings(root);
  if (!s.start_command) return s;
  return { ...s, start_command: redactSecrets(s.start_command).text };
}

export function ticketSource(root: string): TicketSource {
  const v = projectConfig(root)?.ticket_source ?? loadConfig().ticket_source;
  return v === "github" ? "github" : "jira";
}

export function prFeedbackAuthors(root: string): string[] {
  return projectConfig(root)?.pr_feedback_authors ?? [];
}

export function ciRequiredChecks(root: string): string[] {
  return projectConfig(root)?.ci_required_checks ?? [];
}

export function repoInstructionsMax(root: string, fallback = 12_000): number {
  const v = projectConfig(root)?.repo_instructions_max_chars ?? loadConfig().repo_instructions_max_chars;
  return typeof v === "number" && v >= 0 ? v : fallback;
}

export function knowledgeInPrompts(root: string): boolean {
  return (projectConfig(root)?.knowledge_in_prompts ?? loadConfig().knowledge_in_prompts) !== false;
}

export function worktreeSettings(root: string): { enabled: boolean; setup: string | null; sparse: boolean; sparse_paths: string[] } {
  const p = projectConfig(root);
  const enabled = p?.worktree === true;
  return { enabled, setup: p?.worktree_setup ?? null, sparse: enabled && p?.worktree_sparse === true, sparse_paths: p?.worktree_sparse_paths ?? [] };
}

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

export function redactSettings(root: string): { redact_secrets: boolean; redact_extra: string[] } {
  const cfg = loadConfig();
  return { redact_secrets: projectConfig(root)?.redact_secrets ?? cfg.redact_secrets ?? true, redact_extra: cfg.redact_extra ?? [] };
}

export const DEFAULT_BRANCH_PATTERN = "story/{key}";

export function branchName(t: { task_id: string; project_root: string; linked_refs?: { jira_key?: string; github_issue?: number | string } }, patternOverride?: string): string {
  const cfg = loadConfig();
  const proj = projectConfig(t.project_root);
  const pattern = patternOverride ?? proj?.branch_pattern ?? cfg.branch_pattern ?? DEFAULT_BRANCH_PATTERN;
  const issue = t.linked_refs?.github_issue;
  const jira = t.linked_refs?.jira_key ?? (issue ? `issue-${String(issue).replace(/\D/g, "")}` : undefined);
  const vars: Record<string, string> = { key: jira ?? t.task_id, jira_key: jira ?? t.task_id, task_id: t.task_id };
  const unknown = [...pattern.matchAll(/\{([^}]*)\}/g)].map((m) => m[1]).filter((n) => !(n in vars));
  if (unknown.length) throw new Error(`branch_pattern '${pattern}' uses unknown placeholder(s): ${unknown.join(", ")} (allowed: key, jira_key, task_id)`);
  if (!/\{(key|jira_key|task_id)\}/.test(pattern)) throw new Error(`branch_pattern '${pattern}' must contain {key}, {jira_key} or {task_id}, or every task would share one branch`);
  const name = pattern.replace(/\{([^}]*)\}/g, (_, n) => vars[n]);
  if (!/^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/.test(name) || name.includes("..") || name.endsWith(".lock") || /^(main|master)$/.test(name))
    throw new Error(`branch_pattern '${pattern}' gives invalid or protected branch name '${name}'`);
  return name;
}
