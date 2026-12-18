import { BUILTIN_PLATFORM_IDS } from "./builtin-platforms.js";
import { ROUTING_MODES, TICKET_SOURCES } from "./config.js";

export type Kind = "ticket_source" | "string" | "boolean" | "number" | "string[]" | "platform" | "scope_check" | "routing" | "branch_pattern" | "url" | "positive_number";
export interface Spec { kind: Kind; help: string }

export const PROJECT_SETTINGS: Record<string, Spec & { global?: boolean }> = {
  model: { kind: "string", help: "model name as the repo's AI CLI expects it" },
  branch_pattern: { kind: "branch_pattern", global: true, help: "task branch name, e.g. feature/{key}" },
  ticket_source: { kind: "ticket_source", global: true, help: "jira | github: where this repo's tickets live (default jira); github makes the agent read GitHub issues" },
  test_command: { kind: "string", help: "command that runs the repo's tests" },
  lint_command: { kind: "string", help: "lint command run before the AI code review (none = skip; default: detected)" },
  typecheck_command: { kind: "string", help: "typecheck command run before the AI code review (none = skip; default: detected)" },
  dependency_audit_command: { kind: "string", help: "dependency audit run before the AI review (none = skip; default: detected from the lock file: npm audit, pnpm audit, pip-audit, dotnet list package --vulnerable, govulncheck)" },
  static_analysis_command: { kind: "string", help: "static analysis run before the AI review, e.g. semgrep --config auto --error or bandit -r . (default: none; a non-zero exit fails the pre-review)" },
  require_model: { kind: "boolean", global: true, help: "refuse a worker session that has no model set (no role model_group, role model, repo model or platform model) instead of letting the AI CLI pick its own default (default true; false allows the CLI default)" },
  tests_first: { kind: "boolean", global: true, help: "write failing tests in a separate session first and freeze them" },
  routing: { kind: "routing", global: true, help: "triage | assessment | full: how a new task gets its route. triage (default) keeps the heavy or light choice from the triage flags (full or direct route); assessment lets the small model's rating choose full, light, direct or answer, with hard floors; full sends every task to the full route" },
  scope_check: { kind: "scope_check", global: true, help: "off | warn | fail: files touched outside the plan's scope" },
  shape_check: { kind: "scope_check", global: true, help: "off | warn | fail: built-in scan of added C# lines for forbidden shapes (throw ex;, async void, .Result, empty catch, string-built SQL), run before the AI review (default fail)" },
  scope_allow: { kind: "string[]", global: true, help: "extra paths always allowed by the scope check" },
  redact_secrets: { kind: "boolean", global: true, help: "remove secret-looking strings from prompts" },
  repo_instructions_max_chars: { kind: "number", global: true, help: "cap on characters of the repo's own instruction files put in analysis prompts (default 12000; 0 = none)" },
  knowledge_in_prompts: { kind: "boolean", global: true, help: "put an index of the project's knowledge pages in worker prompts (default true; nothing is added without pages)" },
  prompt_addendum: { kind: "boolean", global: true, help: "let the small model's assessment add extra context to the worker prompt, as a block labelled untrusted data that cannot change scope, gates, restrictions or frozen tests (default false)" },
  e2e_command: { kind: "string", help: "command that runs the repo's end-to-end tests against a running stack (non-zero exit = failed); needed for dispatch_e2e_task" },
  e2e_paths: { kind: "string[]", help: "folders or globs an e2e session may write to, e.g. e2e (anything else it touches fails the dispatch)" },
  pr_feedback_authors: { kind: "string[]", help: "GitHub logins whose PR review comments may be approved for a fix without extra confirmation (others need the human to confirm by name; bots such as Copilot are labelled)" },
  ci_required_checks: { kind: "string[]", help: "names of the PR checks the CI gate counts when GitHub marks none as required (an unlisted check is shown, never blocks)" },
  deploy_environments: { kind: "string[]", help: "ordered environments for the deploy option, e.g. staging,production (default production). A deploy needs the one before it verified for the same commit; only the last needs the human's approval" },
  deploy_workflow: { kind: "string", help: "the pipeline the agent triggers for a deploy: a GitHub Actions workflow file name (run with workflow_dispatch). Shown to the human with every proposal; the option deploy needs it" },
  deploy_verify_checks: { kind: "string[]", help: "smoke checks that must pass after a deploy, as <environment>:<check name>, e.g. production:smoke. An environment with none is recorded as deployed but never as verified" },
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

export function coerce(key: string, spec: Spec, raw: unknown, cfg: any): unknown {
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
    case "routing":
      if (typeof text === "string" && (ROUTING_MODES as readonly string[]).includes(text)) return text;
      throw bad(`expected ${ROUTING_MODES.join(", ")}`);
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
