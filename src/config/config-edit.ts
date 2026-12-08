import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { dataDir, normRoot } from "../shared/paths.js";
import { BUILTIN_PLATFORM_IDS } from "./builtin-platforms.js";
import { HOOK_EVENTS, FEATURE_OPTIONS, FEATURE_NEEDS, MODEL_ROLES, type HookDef, type HookEvent, type FeatureOption } from "./config.js";

/**
 * One place that edits config.json, used by both the CLI (`sdlc-orchestrator config ...`) and the MCP tools, so the two
 * ways of changing settings validate the same way. Only the settings listed here can be set; anything else is refused.
 */

type Kind = "string" | "boolean" | "number" | "string[]" | "platform" | "scope_check" | "branch_pattern";
interface Spec { kind: Kind; help: string }

/** Settings that can be set per project (projects.<root>.<key>) and, for the ones marked global, for every project. */
export const PROJECT_SETTINGS: Record<string, Spec & { global?: boolean }> = {
  platform: { kind: "platform", help: "AI platform for all work on this repo" },
  analysis_platform: { kind: "platform", global: true, help: "platform for read-only analysis stages" },
  coding_platform: { kind: "platform", global: true, help: "platform for coding sessions" },
  review_platform: { kind: "platform", global: true, help: "platform for the independent code review" },
  model: { kind: "string", help: "model name as the repo's AI CLI expects it" },
  triage_model: { kind: "string", global: true, help: "model for the triage-analysis session (default: the repo's model)" },
  analysis_model: { kind: "string", global: true, help: "model for requirement, design, plan, breakdown, bug analysis and knowledge sessions (default: the repo's model)" },
  coding_model: { kind: "string", global: true, help: "model for coding sessions (default: the repo's model)" },
  test_model: { kind: "string", global: true, help: "model for the test-authoring and e2e sessions (default: the repo's model)" },
  retry_model: { kind: "string", global: true, help: "model for a coding session that retries after failed tests, e.g. a stronger one than coding_model (default: the coding model)" },
  review_model: { kind: "string", global: true, help: "model for the independent code review (default: the platform's own)" },
  branch_pattern: { kind: "branch_pattern", global: true, help: "task branch name, e.g. feature/{key}" },
  test_command: { kind: "string", help: "command that runs the repo's tests" },
  lint_command: { kind: "string", help: "lint command run before the AI code review (none = skip; default: detected)" },
  typecheck_command: { kind: "string", help: "typecheck command run before the AI code review (none = skip; default: detected)" },
  dependency_audit_command: { kind: "string", help: "dependency audit run before the AI review (none = skip; default: detected from the lock file: npm audit, pnpm audit, pip-audit, dotnet list package --vulnerable, govulncheck)" },
  static_analysis_command: { kind: "string", help: "static analysis run before the AI review, e.g. semgrep --config auto --error or bandit -r . (default: none; a non-zero exit fails the pre-review)" },
  tests_first: { kind: "boolean", global: true, help: "write failing tests in a separate session first and freeze them" },
  scope_check: { kind: "scope_check", global: true, help: "off | warn | fail: files touched outside the plan's scope" },
  shape_check: { kind: "scope_check", global: true, help: "off | warn | fail: built-in scan of added C# lines for forbidden shapes (throw ex;, async void, .Result, empty catch, string-built SQL), run before the AI review (default fail)" },
  scope_allow: { kind: "string[]", global: true, help: "extra paths always allowed by the scope check" },
  redact_secrets: { kind: "boolean", global: true, help: "remove secret-looking strings from prompts" },
  repo_instructions_max_chars: { kind: "number", global: true, help: "cap on characters of the repo's own instruction files put in analysis prompts (default 12000; 0 = none)" },
  knowledge_in_prompts: { kind: "boolean", global: true, help: "put an index of the project's knowledge pages in worker prompts (default true; nothing is added without pages)" },
  e2e_command: { kind: "string", help: "command that runs the repo's end-to-end tests against a running stack (non-zero exit = failed); needed for dispatch_e2e_task" },
  e2e_paths: { kind: "string[]", help: "folders or globs an e2e session may write to, e.g. e2e (anything else it touches fails the dispatch)" },
  pr_feedback_authors: { kind: "string[]", help: "GitHub logins whose PR review comments may be approved for a fix without extra confirmation (others need the human to confirm by name; bots such as Copilot are labelled)" },
  ci_required_checks: { kind: "string[]", help: "names of the PR checks the CI gate counts when GitHub marks none as required (an unlisted check is shown, never blocks)" },
  worktree: { kind: "boolean", help: "give each task its own git worktree so stories can run in parallel (default false)" },
  worktree_setup: { kind: "string", help: "command run once in each new worktree, e.g. npm ci" },
  worktree_sparse: { kind: "boolean", help: "with worktree on: check out only worktree_sparse_paths and the plan's target files, not the whole repo (default false)" },
  worktree_sparse_paths: { kind: "string[]", help: "folders always checked out in a sparse worktree, e.g. libs/shared,config" },
};
export const GLOBAL_ONLY_SETTINGS: Record<string, Spec> = {
  default_platform: { kind: "platform", help: "platform used when nothing else is configured" },
  dispatch_timeout_minutes: { kind: "number", help: "a session running longer than this is killed" },
  dispatch_retention_days: { kind: "number", help: "finished dispatch folders older than this are deleted at startup (0 keeps all)" },
};

/** `autopilot.<field>` settings (global only): how `sdlc-orchestrator autopilot` starts the agent. */
export const AUTOPILOT_SETTINGS: Record<string, Spec> = {
  platform: { kind: "platform", help: "copilot | claude: CLI that runs the orchestrator agent (default: default_platform)" },
  agent: { kind: "string", help: "name of the installed orchestrator agent (default orchestrator)" },
  command: { kind: "string", help: "another CLI to run instead of copilot/claude" },
  interval_seconds: { kind: "number", help: "seconds between rounds (default 20)" },
  tick_timeout_minutes: { kind: "number", help: "one agent turn is stopped after this many minutes (default 30)" },
  max_concurrent_turns: { kind: "number", help: "turns run at once, only for tasks in repos with worktree on (default 1)" },
};

/** `<role>.platform` and `<role>.model`: the nested form of the role settings, per repo or global. Help text for `config show`. */
export const ROLE_SETTINGS: Record<string, string> = Object.fromEntries(MODEL_ROLES.flatMap((r) => [
  [`${r}.platform`, `platform for ${r} sessions (default: default_platform); 'default' = default_platform`],
  [`${r}.model`, `model for ${r} sessions, as that platform's CLI expects it; 'default' = no ${r} model (the repo's model, then the platform's)`],
]));

/** A flat role key (analysis_model, review_platform...) written after a nested one would be silently overridden by it, so writing the flat key clears the nested field. */
function clearNested(holder: any, key: string) {
  const m = /^(triage|analysis|coding|test|review)_(platform|model)$/.exec(key);
  if (!m || !holder?.[m[1]]) return;
  delete holder[m[1]][m[2]];
  if (!Object.keys(holder[m[1]]).length) delete holder[m[1]];
}

const configFile = () => process.env.SDLC_CONFIG ?? join(dataDir(), "config.json");

export function readRawConfig(): any {
  const f = configFile();
  return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : { default_platform: "claude", platforms: {} };
}
function writeRawConfig(cfg: any) {
  const f = configFile();
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(f, JSON.stringify(cfg, null, 2));
}

/** The key under which a repo is stored: the existing spelling if registered, else a forward-slash absolute path. */
function projectKey(cfg: any, root: string): string {
  const abs = normRoot(resolve(root));
  return Object.keys(cfg.projects ?? {}).find((k) => normRoot(k).toLowerCase() === abs.toLowerCase()) ?? abs;
}

function coerce(key: string, spec: Spec, raw: unknown, cfg: any): unknown {
  const bad = (m: string) => new Error(`${key}: ${m}`);
  const text = typeof raw === "string" ? raw.trim() : raw;
  switch (spec.kind) {
    case "boolean":
      if (typeof raw === "boolean") return raw;
      if (typeof text === "string" && /^(true|on|yes)$/i.test(text)) return true;
      if (typeof text === "string" && /^(false|off|no)$/i.test(text)) return false;
      throw bad("expected true or false");
    case "number": {
      const n = Number(raw);
      if (raw === "" || !Number.isFinite(n) || n < 0) throw bad("expected a number >= 0");
      return n;
    }
    case "string[]": {
      const list = Array.isArray(raw) ? raw : typeof text === "string" ? text.split(",").map((s) => s.trim()).filter(Boolean) : null;
      if (!list || list.some((x) => typeof x !== "string")) throw bad("expected a list of strings");
      return list;
    }
    case "scope_check":
      if (text === "off" || text === "warn" || text === "fail") return text;
      throw bad("expected off, warn or fail");
    case "platform": {
      if (typeof text !== "string" || !text) throw bad("expected a platform id");
      const known = new Set([...BUILTIN_PLATFORM_IDS, ...Object.keys(cfg.platforms ?? {})]);
      if (!known.has(text)) throw bad(`unknown platform '${text}' (built in: claude, copilot, cursor; or declare it under platforms in config.json)`);
      return text;
    }
    case "branch_pattern": {
      if (typeof text !== "string") throw bad("expected a pattern");
      const names = [...text.matchAll(/\{([^}]*)\}/g)].map((m) => m[1]);
      if (!names.some((n) => ["key", "jira_key", "task_id"].includes(n)) || names.some((n) => !["key", "jira_key", "task_id"].includes(n)))
        throw bad("must contain {key}, {jira_key} or {task_id} and use no other placeholder");
      return text;
    }
    default:
      if (typeof text !== "string" || !text) throw bad("expected non-empty text");
      return text;
  }
}

export function addProject(root: string, opts: { requireExists?: boolean } = {}): { project_root: string; added: boolean } {
  const abs = resolve(root);
  if (opts.requireExists !== false && !existsSync(abs)) throw new Error(`not found: ${normRoot(abs)}`);
  const cfg = readRawConfig();
  cfg.projects = cfg.projects ?? {};
  const key = projectKey(cfg, root);
  const added = !cfg.projects[key];
  cfg.projects[key] ??= {};
  writeRawConfig(cfg);
  return { project_root: key, added };
}

export function removeProject(root: string): { project_root: string; removed: boolean } {
  const cfg = readRawConfig();
  const key = projectKey(cfg, root);
  const removed = !!cfg.projects?.[key];
  if (removed) { delete cfg.projects[key]; writeRawConfig(cfg); }
  return { project_root: key, removed };
}

/** Set (or, with value null, unset) one setting for a repo, or globally when `root` is omitted. */
export function updateSetting(root: string | undefined, key: string, value: unknown): { scope: string; key: string; value: unknown; unset: boolean } {
  const cfg = readRawConfig();
  const unset = value === null || value === undefined;
  // platforms.<id>.model: the model a platform uses everywhere
  const pm = /^platforms\.([A-Za-z0-9_-]+)\.model$/.exec(key);
  if (pm) {
    if (root) throw new Error("platforms.<id>.model is global; for one repo set 'model' on the repo");
    cfg.platforms = cfg.platforms ?? {};
    if (unset) { if (cfg.platforms[pm[1]]) delete cfg.platforms[pm[1]].model; }
    else cfg.platforms[pm[1]] = { ...(cfg.platforms[pm[1]] ?? {}), model: coerce(key, { kind: "string", help: "" }, value, cfg) };
    writeRawConfig(cfg);
    return { scope: "global", key, value: cfg.platforms[pm[1]]?.model ?? null, unset };
  }
  // autopilot.<field>: how the unattended runner starts the orchestrator agent (global only)
  const ap = /^autopilot\.(.+)$/.exec(key);
  if (ap) {
    const spec = AUTOPILOT_SETTINGS[ap[1]];
    if (!spec) throw new Error(`'${key}' is not a setting. Settable: ${Object.keys(AUTOPILOT_SETTINGS).map((k) => `autopilot.${k}`).join(", ")}`);
    if (root) throw new Error("autopilot.* settings are global; omit --repo");
    cfg.autopilot = cfg.autopilot ?? {};
    if (unset) delete cfg.autopilot[ap[1]];
    else {
      const v = coerce(key, spec, value, cfg);
      if (ap[1] === "platform" && v !== "copilot" && v !== "claude") throw new Error(`${key}: expected copilot or claude (for another CLI set autopilot.command)`);
      cfg.autopilot[ap[1]] = v;
    }
    if (!Object.keys(cfg.autopilot).length) delete cfg.autopilot;
    writeRawConfig(cfg);
    return { scope: "global", key, value: cfg.autopilot?.[ap[1]] ?? null, unset };
  }
  // <role>.platform / <role>.model: the nested role settings. 'default' (or 'null') is stored as null = use the default.
  const rs = /^(triage|analysis|coding|test|review)\.(platform|model)$/.exec(key);
  if (rs) {
    const [, role, field] = rs;
    let holder: any = cfg;
    let scope = "global";
    if (root) {
      scope = projectKey(cfg, root);
      if (!cfg.projects?.[scope]) throw new Error(`${scope} is not registered; add it first: sdlc-orchestrator repos add <path>`);
      holder = cfg.projects[scope];
    }
    if (unset) {
      if (holder[role]) { delete holder[role][field]; if (!Object.keys(holder[role]).length) delete holder[role]; }
    } else {
      const text = typeof value === "string" ? value.trim() : value;
      const reset = text === "default" || text === "null";
      const v = reset ? null : coerce(key, { kind: field === "platform" ? "platform" : "string", help: "" }, value, cfg);
      holder[role] = { ...(holder[role] ?? {}), [field]: v };
    }
    writeRawConfig(cfg);
    return { scope, key, value: holder[role]?.[field] ?? null, unset };
  }
  if (root) {
    const spec = PROJECT_SETTINGS[key];
    if (!spec) throw new Error(`'${key}' cannot be set per repo. Settable: ${[...Object.keys(PROJECT_SETTINGS), ...Object.keys(ROLE_SETTINGS)].join(", ")}`);
    const pk = projectKey(cfg, root);
    if (!cfg.projects?.[pk]) throw new Error(`${pk} is not registered; add it first: sdlc-orchestrator repos add <path>`);
    clearNested(cfg.projects[pk], key);
    if (unset) delete cfg.projects[pk][key];
    else cfg.projects[pk][key] = coerce(key, spec, value, cfg);
    writeRawConfig(cfg);
    return { scope: pk, key, value: cfg.projects[pk][key] ?? null, unset };
  }
  const spec = GLOBAL_ONLY_SETTINGS[key] ?? (PROJECT_SETTINGS[key]?.global ? PROJECT_SETTINGS[key] : undefined);
  if (!spec) {
    const ok = [...Object.keys(GLOBAL_ONLY_SETTINGS), ...Object.entries(PROJECT_SETTINGS).filter(([, v]) => v.global).map(([k]) => k), "platforms.<id>.model", ...Object.keys(ROLE_SETTINGS)];
    throw new Error(`'${key}' cannot be set globally. Settable: ${ok.join(", ")}`);
  }
  if (key === "default_platform" && unset) throw new Error("default_platform cannot be unset");
  clearNested(cfg, key);
  if (unset) delete cfg[key]; else cfg[key] = coerce(key, spec, value, cfg);
  writeRawConfig(cfg);
  return { scope: "global", key, value: cfg[key] ?? null, unset };
}

const SETTING_RULES: Record<"jira_project" | "confluence_space" | "confluence_root_page" | "docs_language", { re: RegExp; hint: string }> = {
  jira_project: { re: /^[A-Z][A-Z0-9_]{1,9}$/, hint: "a Jira project key such as PM or FLOW (capital letters and digits)" },
  confluence_space: { re: /^[A-Za-z0-9~_-]{1,255}$/, hint: "a Confluence space key such as ENG" },
  confluence_root_page: { re: /^[0-9]{1,20}$/, hint: "the numeric id of the page (the number in its URL)" },
  docs_language: { re: /^en$/, hint: "en (documents are English only)" },
};
export type AtlassianField = keyof typeof SETTING_RULES;

/** Effective on/off of an option in a config object: the repo's value, else the global one, else off. */
function effective(cfg: any, root: string | undefined, o: FeatureOption): boolean {
  const own = root ? cfg.projects?.[projectKey(cfg, root)]?.features?.[o] : undefined;
  return own ?? cfg.features?.[o] ?? false;
}

/**
 * Turn lifecycle options on or off for a repo (or globally without `root`); `null` removes the value so the global one applies.
 * Refused, with nothing written, when an option is unknown, when turning it on would leave a needed setting unset (per repo) or a
 * needed option off, or when turning one off would strand an option that depends on it.
 */
export function setFeatures(root: string | undefined, changes: Record<string, boolean | null>): { scope: string; features: Record<string, boolean> } {
  const cfg = readRawConfig();
  let holder: any = cfg;
  if (root) {
    const pk = projectKey(cfg, root);
    if (!cfg.projects?.[pk]) throw new Error(`${pk} is not registered; add it first: sdlc-orchestrator repos add <path>`);
    holder = cfg.projects[pk];
  }
  for (const [name, v] of Object.entries(changes)) {
    if (!(FEATURE_OPTIONS as readonly string[]).includes(name)) throw new Error(`unknown option '${name}'. Options: ${FEATURE_OPTIONS.join(", ")}`);
    holder.features ??= {};
    if (v === null) delete holder.features[name]; else holder.features[name] = v;
  }
  if (holder.features && !Object.keys(holder.features).length) delete holder.features;
  const pk = root ? projectKey(cfg, root) : undefined;
  for (const o of FEATURE_OPTIONS) {
    if (!(o in changes)) continue;
    const need = FEATURE_NEEDS[o];
    if (effective(cfg, root, o)) {
      for (const dep of need.needs) if (!effective(cfg, root, dep)) throw new Error(`${o} needs ${dep} to be on first: sdlc-orchestrator features set ${dep}=on${root ? " --repo <path>" : " --global"}`);
      if (pk) for (const k of need.settings) if (!cfg.projects[pk][k]) throw new Error(`${o} needs '${k}' for this repo first: sdlc-orchestrator atlassian set --repo <path> --${k.replaceAll("_", "-")} <value>`);
    } else {
      for (const other of FEATURE_OPTIONS) if (FEATURE_NEEDS[other].needs.includes(o) && effective(cfg, root, other)) throw new Error(`cannot turn ${o} off while ${other} is on (it needs ${o}); turn ${other} off first`);
    }
  }
  writeRawConfig(cfg);
  return { scope: pk ?? "global", features: holder.features ?? {} };
}

/** Set (value text) or clear (null) the Jira and Confluence settings of a repo. Clearing one an option still needs is refused. */
export function setAtlassian(root: string, changes: Partial<Record<AtlassianField, string | null>>): { project_root: string; settings: Record<string, string> } {
  const cfg = readRawConfig();
  const pk = projectKey(cfg, root);
  const p = cfg.projects?.[pk];
  if (!p) throw new Error(`${pk} is not registered; add it first: sdlc-orchestrator repos add <path>`);
  for (const [k, raw] of Object.entries(changes) as [AtlassianField, string | null][]) {
    const rule = SETTING_RULES[k];
    if (!rule) throw new Error(`unknown setting '${k}'. Settings: ${Object.keys(SETTING_RULES).join(", ")}`);
    if (raw === null) { delete p[k]; continue; }
    const v = String(raw).trim();
    if (!rule.re.test(v)) throw new Error(`${k}: expected ${rule.hint}`);
    p[k] = v;
  }
  for (const o of FEATURE_OPTIONS) {
    if (!effective(cfg, root, o)) continue;
    const gone = FEATURE_NEEDS[o].settings.find((k) => !p[k]);
    if (gone) throw new Error(`cannot clear '${gone}': option ${o} is on for this repo and needs it. Turn ${o} off first`);
  }
  writeRawConfig(cfg);
  return { project_root: pk, settings: Object.fromEntries(Object.keys(SETTING_RULES).filter((k) => p[k]).map((k) => [k, p[k]])) };
}

/** Hooks of one repo, or the global ones when `root` is omitted. */
function hookList(cfg: any, root?: string): HookDef[] {
  return (root ? cfg.projects?.[projectKey(cfg, root)]?.hooks : cfg.hooks) ?? [];
}

export function listHooks(root?: string): { scope: string; hooks: HookDef[] }[] {
  const cfg = readRawConfig();
  if (root) return [{ scope: projectKey(cfg, root), hooks: hookList(cfg, root) }];
  return [{ scope: "global", hooks: hookList(cfg) }, ...Object.entries<any>(cfg.projects ?? {}).map(([k, v]) => ({ scope: k, hooks: (v?.hooks ?? []) as HookDef[] }))].filter((g) => g.hooks.length || g.scope === "global");
}

/** Add one hook for a repo, or globally without `root`. Names are unique within a scope. */
export function addHook(root: string | undefined, h: { name: string; event: string; command: string; stages?: string[]; timeout_seconds?: number }): { scope: string; hook: HookDef } {
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(h.name ?? "")) throw new Error("hook name: 1-40 letters, digits, - or _");
  if (!(HOOK_EVENTS as readonly string[]).includes(h.event)) throw new Error(`event '${h.event}' unknown. Events: ${HOOK_EVENTS.join(", ")}`);
  if (typeof h.command !== "string" || !h.command.trim()) throw new Error("hook command: expected non-empty text");
  if (h.timeout_seconds !== undefined && (!Number.isFinite(h.timeout_seconds) || h.timeout_seconds < 1 || h.timeout_seconds > 600)) throw new Error("timeout_seconds: expected 1 to 600");
  const cfg = readRawConfig();
  let holder: any = cfg;
  if (root) {
    const pk = projectKey(cfg, root);
    if (!cfg.projects?.[pk]) throw new Error(`${pk} is not registered; add it first: sdlc-orchestrator repos add <path>`);
    holder = cfg.projects[pk];
  }
  holder.hooks ??= [];
  if (holder.hooks.some((x: HookDef) => x.name === h.name)) throw new Error(`a hook named '${h.name}' already exists here; remove it first`);
  const hook: HookDef = { name: h.name, event: h.event as HookEvent, command: h.command.trim(), ...(h.stages?.length ? { stages: h.stages } : {}), ...(h.timeout_seconds !== undefined ? { timeout_seconds: h.timeout_seconds } : {}) };
  holder.hooks.push(hook);
  writeRawConfig(cfg);
  return { scope: root ? projectKey(cfg, root) : "global", hook };
}

export function removeHook(root: string | undefined, name: string): { scope: string; removed: boolean } {
  const cfg = readRawConfig();
  const holder: any = root ? cfg.projects?.[projectKey(cfg, root)] : cfg;
  const before: HookDef[] = holder?.hooks ?? [];
  const removed = before.some((x) => x.name === name);
  if (removed) {
    holder.hooks = before.filter((x) => x.name !== name);
    if (!holder.hooks.length) delete holder.hooks;
    writeRawConfig(cfg);
  }
  return { scope: root ? projectKey(cfg, root) : "global", removed };
}

/** What is configured: the global settings and every registered repo (or just `root`). */
export function describeConfig(root?: string) {
  const cfg = readRawConfig();
  const global: Record<string, unknown> = {};
  const globalKeys = [...Object.keys(GLOBAL_ONLY_SETTINGS), ...Object.entries(PROJECT_SETTINGS).filter(([, v]) => v.global).map(([k]) => k)];
  for (const k of [...globalKeys, ...MODEL_ROLES]) if (cfg[k] !== undefined) global[k] = cfg[k];
  const platforms = Object.fromEntries(Object.entries<any>(cfg.platforms ?? {}).map(([id, p]) => [id, { model: p?.model ?? null, command: p?.command ?? null }]));
  const want = root ? projectKey(cfg, root) : undefined;
  const projects = Object.fromEntries(Object.entries<any>(cfg.projects ?? {}).filter(([k]) => !want || k === want));
  if (cfg.autopilot) global.autopilot = cfg.autopilot;
  if (cfg.hooks?.length) global.hooks = cfg.hooks;
  if (cfg.features && Object.keys(cfg.features).length) global.features = cfg.features;
  return { global, platforms, projects, autopilot_settings: Object.fromEntries(Object.entries(AUTOPILOT_SETTINGS).map(([k, v]) => [`autopilot.${k}`, v.help])), project_settings: { ...Object.fromEntries(Object.entries(PROJECT_SETTINGS).map(([k, v]) => [k, v.help])), ...ROLE_SETTINGS } };
}
