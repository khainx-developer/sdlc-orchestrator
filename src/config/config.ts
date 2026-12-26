import { resolve, isAbsolute } from "node:path";
import { dataDir, normRoot } from "../shared/paths.js";
import { redactSecrets } from "./redact.js";
import type { PlatformOverride } from "../ai-runtime-adapter/platforms/platforms.js";
import type { ProjectMcpServers } from "./project-mcp.js";
import { DEFAULT_CORE_CONFIG, GROUP_STRATEGIES, normalizeGroup, readConfigFile, withCoreDefaults, type CoreConfig, type CoreProjectConfig, type GroupDef, type GroupMember, type GroupStrategy, type ResolvedGroup } from "../ai-factory-core/config/core-config.js";

export type { PlatformOverride, GroupDef, GroupMember, GroupStrategy, ResolvedGroup };
export { GROUP_STRATEGIES, normalizeGroup };

export type ScopeCheck = "off" | "warn" | "fail";

export interface BudgetConfig {
  task_tokens?: number;
  task_cost_usd?: number;
  action?: "warn" | "block";
}

export const TICKET_SOURCES = ["jira", "github"] as const;
export type TicketSource = (typeof TICKET_SOURCES)[number];

export const FEATURE_OPTIONS = ["confluence_pull", "confluence_push", "jira_write", "ci_gate", "pr_feedback", "test_levels", "db_schema", "deploy"] as const;
export type FeatureOption = (typeof FEATURE_OPTIONS)[number];
export type FeaturesConfig = Partial<Record<FeatureOption, boolean>>;

export const FEATURE_NEEDS: Record<FeatureOption, { settings: ("jira_project" | "confluence_space" | "confluence_root_page" | "deploy_workflow")[]; needs: FeatureOption[]; help: string }> = {
  confluence_pull: { settings: ["confluence_space", "confluence_root_page"], needs: [], help: "read Confluence pages into the local copy and use them as context" },
  confluence_push: { settings: [], needs: ["confluence_pull"], help: "push approved local changes and doc-update proposals to Confluence" },
  jira_write: { settings: ["jira_project"], needs: [], help: "create and update backlog stories" },
  ci_gate: { settings: [], needs: [], help: "read the PR's required checks as a gate, with its own retry limit" },
  pr_feedback: { settings: [], needs: [], help: "bring PR review comments (human and Copilot) and Sonar issues into the workflow: the human chooses what is fixed" },
  test_levels: { settings: [], needs: [], help: "label Test Plan tests unit, API or e2e and check coverage by level" },
  deploy: { settings: ["deploy_workflow"], needs: ["ci_gate"], help: "record and gate a deploy that the repo's own pipeline performs: the human approves the last environment, and the result is recorded per commit" },
  db_schema: { settings: [], needs: [], help: "let the agent read the database structure through a database MCP server (read-only login) and propose it as a local knowledge page" },
};

export const HOOK_EVENTS = ["pre_transition", "stage_entered", "task_done", "needs_attention", "stage_approved", "pre_dispatch", "post_dispatch", "session_pre_tool", "session_post_tool", "session_stop"] as const;
export type HookEvent = (typeof HOOK_EVENTS)[number];
export const SESSION_HOOK_EVENTS: readonly HookEvent[] = ["session_pre_tool", "session_post_tool", "session_stop"];
export const BLOCKING_HOOK_EVENTS: readonly HookEvent[] = ["pre_transition", "pre_dispatch"];

export interface HookDef {
  name: string;
  event: HookEvent;
  command: string;
  stages?: string[];
  tools?: string[];
  timeout_seconds?: number;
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

export interface OrchestratorConfig extends CoreConfig {
  analysis_platform?: string;
  coding_platform?: string;
  projects?: Record<string, CoreProjectConfig & { branch_pattern?: string; slug?: string; analysis_platform?: string; coding_platform?: string; test_command?: string;
    lint_command?: string;
    typecheck_command?: string;
    dependency_audit_command?: string;
    static_analysis_command?: string;
    tests_first?: boolean;
    routing?: RoutingMode;
    scope_check?: ScopeCheck;
    shape_check?: ScopeCheck;
    scope_allow?: string[];
    redact_secrets?: boolean;
    budget?: BudgetConfig;
    repo_instructions_max_chars?: number;
    knowledge_in_prompts?: boolean;
    prompt_addendum?: boolean;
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
    hooks?: HookDef[];
    mcp_servers?: ProjectMcpServers;
    features?: FeaturesConfig;
    ci_required_checks?: string[];
    deploy_environments?: string[];
    deploy_workflow?: string;
    deploy_verify_checks?: string[];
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
  routing?: RoutingMode;
  scope_check?: ScopeCheck;
  shape_check?: ScopeCheck;
  scope_allow?: string[];
  repo_instructions_max_chars?: number;
  knowledge_in_prompts?: boolean;
  prompt_addendum?: boolean;
  redact_secrets?: boolean;
  redact_extra?: string[];
  budget?: BudgetConfig;
  hooks?: HookDef[];
  features?: FeaturesConfig;
  autopilot?: AutopilotConfig;
  shared_dir?: string;
  skills_dir?: string;
}

export const DEFAULT_CONFIG: OrchestratorConfig = { ...DEFAULT_CORE_CONFIG };

export function teamDir(): string {
  const s = loadConfig().shared_dir;
  return s ? resolve(dataDir(), s) : dataDir();
}

export function loadConfig(): OrchestratorConfig {
  const user = readConfigFile();
  return user ? withCoreDefaults(user) as OrchestratorConfig : DEFAULT_CONFIG;
}

type ProjectEntry = NonNullable<OrchestratorConfig["projects"]>[string];

const sameRoot = (a: string, b: string) => normRoot(a) === normRoot(b);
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

export const TIERS = ["small", "medium", "large"] as const;
export type ModelTier = (typeof TIERS)[number];

export function requireModel(root: string): boolean {
  return (projectConfig(root)?.require_model ?? loadConfig().require_model) !== false;
}

export function modelFor(root: string, explicit?: string | null): string | undefined {
  return explicit || projectConfig(root)?.model || undefined;
}

export function tierGroup(tier: ModelTier | undefined): ResolvedGroup | undefined {
  if (!tier) return undefined;
  const groups = loadConfig().model_groups ?? {};
  const i = TIERS.indexOf(tier);
  const order = [...TIERS.slice(i), ...TIERS.slice(0, i).reverse()];
  for (const t of order) { const g = normalizeGroup(t, groups[t]); if (g) return g; }
  return undefined;
}

export function tierGroups(): Record<ModelTier, ResolvedGroup | null> {
  const groups = loadConfig().model_groups ?? {};
  return { small: normalizeGroup("small", groups.small) ?? null, medium: normalizeGroup("medium", groups.medium) ?? null, large: normalizeGroup("large", groups.large) ?? null };
}

export function tiersWithoutModel(): ModelTier[] {
  const g = tierGroups();
  return TIERS.filter((t) => !g[t]);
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

export type RoutingMode = "triage" | "assessment" | "full";
export const ROUTING_MODES: readonly RoutingMode[] = ["triage", "assessment", "full"];

export function routingMode(root: string): RoutingMode {
  const v = projectConfig(root)?.routing ?? loadConfig().routing;
  return ROUTING_MODES.includes(v as RoutingMode) ? (v as RoutingMode) : "triage";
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

export function promptAddendumOn(root: string): boolean {
  return (projectConfig(root)?.prompt_addendum ?? loadConfig().prompt_addendum) === true;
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
