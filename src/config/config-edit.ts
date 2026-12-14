import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { dataDir, normRoot } from "../shared/paths.js";
import { BUILTIN_PLATFORM_IDS } from "./builtin-platforms.js";
import { TICKET_SOURCES, HOOK_EVENTS, FEATURE_OPTIONS, FEATURE_NEEDS, MODEL_ROLES, GROUP_ROLES, GROUP_STRATEGIES, normalizeGroup, type GroupMember, type GroupDef, type GroupStrategy, type ResolvedGroup, type HookDef, type HookEvent, type FeatureOption } from "./config.js";


type Kind = "ticket_source" | "string" | "boolean" | "number" | "string[]" | "platform" | "scope_check" | "branch_pattern" | "url" | "positive_number";
interface Spec { kind: Kind; help: string }

export const PROJECT_SETTINGS: Record<string, Spec & { global?: boolean }> = {
  analysis_platform: { kind: "platform", global: true, help: "platform for read-only analysis stages" },
  coding_platform: { kind: "platform", global: true, help: "platform for coding sessions" },
  review_platform: { kind: "platform", global: true, help: "platform for the independent code review" },
  verify_platform: { kind: "platform", global: true, help: "platform for the browser verification session" },
  model: { kind: "string", help: "model name as the repo's AI CLI expects it" },
  triage_model: { kind: "string", global: true, help: "model for the triage-analysis session (default: the repo's model)" },
  analysis_model: { kind: "string", global: true, help: "model for requirement, design, plan, breakdown, bug analysis and knowledge sessions (default: the repo's model)" },
  coding_model: { kind: "string", global: true, help: "model for coding sessions (default: the repo's model)" },
  test_model: { kind: "string", global: true, help: "model for the test-authoring and e2e sessions (default: the repo's model)" },
  retry_model: { kind: "string", global: true, help: "model for a coding session that retries after failed tests, e.g. a stronger one than coding_model (default: the coding model)" },
  review_model: { kind: "string", global: true, help: "model for the independent code review (default: the platform's own)" },
  verify_model: { kind: "string", global: true, help: "model for the browser verification session (default: the repo's model)" },
  branch_pattern: { kind: "branch_pattern", global: true, help: "task branch name, e.g. feature/{key}" },
  ticket_source: { kind: "ticket_source", global: true, help: "jira | github: where this repo's tickets live (default jira); github makes the agent read GitHub issues" },
  test_command: { kind: "string", help: "command that runs the repo's tests" },
  lint_command: { kind: "string", help: "lint command run before the AI code review (none = skip; default: detected)" },
  typecheck_command: { kind: "string", help: "typecheck command run before the AI code review (none = skip; default: detected)" },
  dependency_audit_command: { kind: "string", help: "dependency audit run before the AI review (none = skip; default: detected from the lock file: npm audit, pnpm audit, pip-audit, dotnet list package --vulnerable, govulncheck)" },
  static_analysis_command: { kind: "string", help: "static analysis run before the AI review, e.g. semgrep --config auto --error or bandit -r . (default: none; a non-zero exit fails the pre-review)" },
  require_model: { kind: "boolean", global: true, help: "refuse a worker session that has no model set (no role model_group, role model, repo model or platform model) instead of letting the AI CLI pick its own default (default true; false allows the CLI default)" },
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
  verify_url: { kind: "url", help: "URL the verify session opens in the browser, e.g. https://app.example.test" },
  verify_start_command: { kind: "string", help: "optional command to start the app before verification (runs in the worktree)" },
  verify_headed: { kind: "boolean", help: "headed browser for verify (default true)" },
  verify_handover_timeout: { kind: "positive_number", help: "minutes before an open handover or pause ends the session (default 30)" },
};
export const GLOBAL_ONLY_SETTINGS: Record<string, Spec> = {
  default_platform: { kind: "platform", help: "platform used when nothing else is configured" },
  dispatch_timeout_minutes: { kind: "number", help: "a session running longer than this is killed" },
  dispatch_retention_days: { kind: "number", help: "finished dispatch folders older than this are deleted at startup (0 keeps all)" },
  max_concurrent: { kind: "positive_number", help: "sessions one AI platform runs at once; the rest wait in a queue (default: no limit; platforms.<id>.max_concurrent overrides it)" },
};

export const CONTAINER_SETTINGS: Record<string, Spec> = {
  image: { kind: "string", help: "image the container runtime starts; it must hold the worker CLI (required when a platform's runtime is container)" },
  engine: { kind: "string", help: "container engine command (default docker; only docker is tested)" },
  network: { kind: "string", help: "engine network the container joins (default: the engine's own default; the worker CLI needs to reach its AI service)" },
  memory_mb: { kind: "positive_number", help: "memory limit of one container, in MB (default: none)" },
  cpus: { kind: "positive_number", help: "CPU limit of one container (default: none)" },
  env: { kind: "string[]", help: "names of environment variables passed into the container, for example an API key; nothing else is passed" },
};

export const AUTOPILOT_SETTINGS: Record<string, Spec> = {
  platform: { kind: "platform", help: "copilot | claude: CLI that runs the orchestrator agent (default: default_platform)" },
  agent: { kind: "string", help: "name of the installed orchestrator agent (default orchestrator)" },
  command: { kind: "string", help: "another CLI to run instead of copilot/claude" },
  interval_seconds: { kind: "number", help: "seconds between rounds (default 20)" },
  tick_timeout_minutes: { kind: "number", help: "one agent turn is stopped after this many minutes (default 30)" },
  max_concurrent_turns: { kind: "number", help: "turns run at once, only for tasks in repos with worktree on (default 1)" },
};

export const ROLE_SETTINGS: Record<string, string> = Object.fromEntries(MODEL_ROLES.flatMap((r) => [
  [`${r}.platform`, `platform for ${r} sessions (default: default_platform); 'default' = default_platform`],
  [`${r}.model`, `model for ${r} sessions, as that platform's CLI expects it; 'default' = no ${r} model (the repo's model, then the platform's)`],
  ...((GROUP_ROLES as readonly string[]).includes(r) ? [[`${r}.model_group`, `model group for ${r} sessions: its members are tried in order, moving to the next when one hits a usage limit (define groups with: sdlc-orchestrator groups add); 'default' = no group`]] : []),
]));

function clearNested(holder: any, key: string) {
  const m = /^(triage|analysis|coding|test|review|verify)_(platform|model)$/.exec(key);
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
    case "positive_number": {
      const n = Number(raw);
      if (raw === "" || !Number.isFinite(n) || n <= 0) throw bad("expected a number > 0");
      return n;
    }
    case "url": {
      if (typeof text !== "string" || !text) throw bad("expected http or https URL");
      let u: URL;
      try { u = new URL(text); } catch { throw bad("expected http or https URL"); }
      if (u.protocol !== "http:" && u.protocol !== "https:") throw bad("expected http or https URL");
      if (u.username || u.password) throw bad("URL must not contain userinfo");
      return text;
    }
    case "string[]": {
      const list = Array.isArray(raw) ? raw : typeof text === "string" ? text.split(",").map((s) => s.trim()).filter(Boolean) : null;
      if (!list || list.some((x) => typeof x !== "string")) throw bad("expected a list of strings");
      return list;
    }
    case "ticket_source":
      if (typeof text === "string" && (TICKET_SOURCES as readonly string[]).includes(text)) return text;
      throw bad(`expected ${TICKET_SOURCES.join(" or ")}`);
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

const GROUP_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;

function parseMember(spec: string, cfg: any): GroupMember {
  const i = spec.indexOf(":");
  const platform = (i < 0 ? spec : spec.slice(0, i)).trim();
  const model = i < 0 ? "" : spec.slice(i + 1).trim();
  coerce("member", { kind: "platform", help: "" }, platform, cfg);
  return model ? { platform, model } : { platform };
}

export function checkModelGroup(name: string, memberSpecs: string[], cfg: any = readRawConfig()): GroupMember[] {
  if (!GROUP_NAME.test(name ?? "")) throw new Error("group name: 1-40 letters, digits, . _ or -, starting with a letter or digit");
  const known = new Set<string>([...BUILTIN_PLATFORM_IDS, ...Object.keys(cfg.platforms ?? {})]);
  if (known.has(name)) throw new Error(`'${name}' is a platform id; a group needs a different name`);
  if (!memberSpecs.length) throw new Error("a group needs at least one member: <platform>[:<model>]");
  const members = memberSpecs.map((m) => parseMember(m, cfg));
  const seen = new Set<string>();
  for (const m of members) {
    const k = `${m.platform}:${m.model ?? ""}`;
    if (seen.has(k)) throw new Error(`member '${k}' appears twice`);
    seen.add(k);
  }
  return members;
}

export function setModelGroup(name: string, memberSpecs: string[], strategy: GroupStrategy = "sequence"): { name: string; members: GroupMember[]; strategy: GroupStrategy; replaced: boolean } {
  if (!(GROUP_STRATEGIES as readonly string[]).includes(strategy)) throw new Error(`strategy '${strategy}' unknown (${GROUP_STRATEGIES.join(" or ")})`);
  const cfg = readRawConfig();
  const members = checkModelGroup(name, memberSpecs, cfg);
  const replaced = !!cfg.model_groups?.[name];
  const def: GroupDef = strategy === "rotate" ? { strategy, members } : members;
  cfg.model_groups = { ...(cfg.model_groups ?? {}), [name]: def };
  writeRawConfig(cfg);
  return { name, members, strategy, replaced };
}

function usesGroup(holder: any, name: string): string[] {
  return GROUP_ROLES.filter((r) => holder?.[r]?.model_group === name);
}

export function removeModelGroup(name: string): { name: string; removed: boolean } {
  const cfg = readRawConfig();
  if (!cfg.model_groups?.[name]) return { name, removed: false };
  const users = [...usesGroup(cfg, name).map((r) => `global ${r}`), ...Object.entries<any>(cfg.projects ?? {}).flatMap(([k, v]) => usesGroup(v, name).map((r) => `${k} ${r}`))];
  if (users.length) throw new Error(`group '${name}' is still used by: ${users.join(", ")}. Unset those first (config unset <role>.model_group)`);
  delete cfg.model_groups[name];
  if (!Object.keys(cfg.model_groups).length) delete cfg.model_groups;
  writeRawConfig(cfg);
  return { name, removed: true };
}

export function listModelGroups(): Record<string, ResolvedGroup> {
  const raw: Record<string, GroupDef> = readRawConfig().model_groups ?? {};
  return Object.fromEntries(Object.entries(raw).flatMap(([n, d]) => { const g = normalizeGroup(n, d); return g ? [[n, g]] : []; }));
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

export function updateSetting(root: string | undefined, key: string, value: unknown): { scope: string; key: string; value: unknown; unset: boolean } {
  const cfg = readRawConfig();
  const unset = value === null || value === undefined;
  const ct = /^container\.(.+)$/.exec(key);
  if (ct) {
    const spec = CONTAINER_SETTINGS[ct[1]];
    if (!spec) throw new Error(`'${key}' is not a setting. Settable: ${Object.keys(CONTAINER_SETTINGS).map((k) => `container.${k}`).join(", ")}`);
    if (root) throw new Error("container.* settings are global; omit --repo");
    cfg.container = cfg.container ?? {};
    if (unset) delete cfg.container[ct[1]];
    else {
      const v = coerce(key, spec, value, cfg);
      if (ct[1] === "env" && (v as string[]).some((n) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(n))) throw new Error(`${key}: expected variable names`);
      cfg.container[ct[1]] = v;
    }
    if (!Object.keys(cfg.container).length) delete cfg.container;
    writeRawConfig(cfg);
    return { scope: "global", key, value: cfg.container?.[ct[1]] ?? null, unset };
  }
  const rt = /^platforms\.([A-Za-z0-9_-]+)\.runtime$/.exec(key);
  if (rt) {
    if (root) throw new Error("platforms.<id>.runtime is global; omit --repo");
    if (!unset && value !== "local" && value !== "container") throw new Error(`${key}: expected local or container`);
    cfg.platforms = cfg.platforms ?? {};
    if (unset) { if (cfg.platforms[rt[1]]) delete cfg.platforms[rt[1]].runtime; }
    else cfg.platforms[rt[1]] = { ...(cfg.platforms[rt[1]] ?? {}), runtime: value };
    writeRawConfig(cfg);
    return { scope: "global", key, value: cfg.platforms[rt[1]]?.runtime ?? null, unset };
  }
  const pm = /^platforms\.([A-Za-z0-9_-]+)\.(model|max_concurrent)$/.exec(key);
  if (pm) {
    const field = pm[2] as "model" | "max_concurrent";
    if (root) throw new Error(`platforms.<id>.${field} is global; ${field === "model" ? "for one repo set 'model' on the repo" : "it cannot be set per repo"}`);
    cfg.platforms = cfg.platforms ?? {};
    if (unset) { if (cfg.platforms[pm[1]]) delete cfg.platforms[pm[1]][field]; }
    else cfg.platforms[pm[1]] = { ...(cfg.platforms[pm[1]] ?? {}), [field]: coerce(key, { kind: field === "model" ? "string" : "positive_number", help: "" }, value, cfg) };
    writeRawConfig(cfg);
    return { scope: "global", key, value: cfg.platforms[pm[1]]?.[field] ?? null, unset };
  }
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
  const rs = /^(triage|analysis|coding|test|review|verify)\.(platform|model|model_group)$/.exec(key);
  if (rs) {
    const [, role, field] = rs;
    if (field === "model_group" && !(GROUP_ROLES as readonly string[]).includes(role)) throw new Error(`${key}: model groups are not supported for the ${role} role (supported: ${GROUP_ROLES.join(", ")})`);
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
      if (field === "model_group" && !reset && !cfg.model_groups?.[String(text)]) throw new Error(`${key}: no model group named '${text}' (define it first: sdlc-orchestrator groups add ${text} <platform>[:<model>]...; defined: ${Object.keys(cfg.model_groups ?? {}).join(", ") || "none"})`);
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
    const ok = [...Object.keys(GLOBAL_ONLY_SETTINGS), ...Object.entries(PROJECT_SETTINGS).filter(([, v]) => v.global).map(([k]) => k), "platforms.<id>.model", "platforms.<id>.max_concurrent", ...Object.keys(ROLE_SETTINGS)];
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

function effective(cfg: any, root: string | undefined, o: FeatureOption): boolean {
  const own = root ? cfg.projects?.[projectKey(cfg, root)]?.features?.[o] : undefined;
  return own ?? cfg.features?.[o] ?? false;
}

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

function hookList(cfg: any, root?: string): HookDef[] {
  return (root ? cfg.projects?.[projectKey(cfg, root)]?.hooks : cfg.hooks) ?? [];
}

export function listHooks(root?: string): { scope: string; hooks: HookDef[] }[] {
  const cfg = readRawConfig();
  if (root) return [{ scope: projectKey(cfg, root), hooks: hookList(cfg, root) }];
  return [{ scope: "global", hooks: hookList(cfg) }, ...Object.entries<any>(cfg.projects ?? {}).map(([k, v]) => ({ scope: k, hooks: (v?.hooks ?? []) as HookDef[] }))].filter((g) => g.hooks.length || g.scope === "global");
}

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

export function describeConfig(root?: string) {
  const cfg = readRawConfig();
  const global: Record<string, unknown> = {};
  const globalKeys = [...Object.keys(GLOBAL_ONLY_SETTINGS), ...Object.entries(PROJECT_SETTINGS).filter(([, v]) => v.global).map(([k]) => k)];
  for (const k of [...globalKeys, ...MODEL_ROLES]) if (cfg[k] !== undefined) global[k] = cfg[k];
  const platforms = Object.fromEntries(Object.entries<any>(cfg.platforms ?? {}).map(([id, p]) => [id, { model: p?.model ?? null, command: p?.command ?? null, runtime: p?.runtime ?? "local" }]));
  const want = root ? projectKey(cfg, root) : undefined;
  const projects = Object.fromEntries(Object.entries<any>(cfg.projects ?? {}).filter(([k]) => !want || k === want));
  if (cfg.autopilot) global.autopilot = cfg.autopilot;
  if (cfg.container) global.container = cfg.container;
  if (cfg.model_groups && Object.keys(cfg.model_groups).length) global.model_groups = cfg.model_groups;
  if (cfg.hooks?.length) global.hooks = cfg.hooks;
  if (cfg.features && Object.keys(cfg.features).length) global.features = cfg.features;
  return { global, platforms, projects, autopilot_settings: Object.fromEntries(Object.entries(AUTOPILOT_SETTINGS).map(([k, v]) => [`autopilot.${k}`, v.help])), container_settings: Object.fromEntries(Object.entries(CONTAINER_SETTINGS).map(([k, v]) => [`container.${k}`, v.help])), project_settings: { ...Object.fromEntries(Object.entries(PROJECT_SETTINGS).map(([k, v]) => [k, v.help])), ...ROLE_SETTINGS } };
}
