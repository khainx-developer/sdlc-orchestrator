import { dirname, join } from "node:path";
import type { Restrictions, RestrictionsReport } from "../restrictions/restrictions.js";
import { claudeHooksReport, claudeHooksSettings, unsupportedHooksReport, type SessionHookSpec } from "./session-hooks.js";
import { attempt } from "../../shared/attempt.js";

export type { SessionHookPoint, SessionHookSpec } from "./session-hooks.js";

export interface PlatformOverride {
  command?: string;
  extra_args?: string[];
  args?: string[];
  prompt_via?: "stdin" | "arg" | "file";
  model?: string;
  loads_repo_instructions?: boolean;
  limit_patterns?: string[];
  mcp_client?: boolean;
  max_concurrent?: number;
  runtime?: "local" | "container";
}

export type Permission = "read-only" | "read-write";

export interface ReadOnlyTools {
  allow: string[];
  deny: string[];
}

export interface McpToolRef {
  server: string;
  tool?: string;
}

export type McpServerSpec =
  | { command: string; args: string[]; env?: Record<string, string>; tools?: string[] }
  | { type: "http" | "sse"; url: string; headers?: Record<string, string>; tools?: string[] };

export interface McpAccess {
  servers: Record<string, McpServerSpec>;
  allow: McpToolRef[];
  deny: McpToolRef[];
}

export interface DispatchRequest {
  mcp?: McpAccess;
  projectMcp?: Record<string, McpServerSpec>;
  permission: Permission;
  label?: string;
  readOnlyTools?: ReadOnlyTools;
  prompt: string;
  promptFile: string;
  projectRoot: string;
  extraReadRoots: string[];
  model?: string;
  restrictions?: Restrictions;
  sessionHooks?: SessionHookSpec[];
  maxCostUsd?: number;
}

export interface Invocation {
  command: string;
  args: string[];
  stdin?: string;
  files?: { path: string; content: string; secret?: boolean }[];
  restrictions?: RestrictionsReport;
}

export interface Platform {
  id: string;
  label: string;
  command: string;
  enforcesReadOnly: boolean;
  promptVia: "stdin" | "arg" | "file";
  loadsRepoInstructions: boolean;
  supportsAddDir: boolean;
  mcp_client?: boolean;
  passesProjectMcp?: boolean;
  noMcpReason?: string;
  build(req: DispatchRequest, ov: PlatformOverride, promptArg: string): Invocation;
  parseOutput(stdout: string): string;
  parseUsage?(stdout: string): { input_tokens: number; output_tokens: number; cost_usd?: number } | null;
}

export const DEFAULT_READ_ONLY_TOOLS: ReadOnlyTools = {
  allow: ["Read", "Grep", "Glob", "WebSearch", "WebFetch"],
  deny: ["Edit", "Write", "MultiEdit", "NotebookEdit", "Bash"],
};

function claudeRestrictions(req: DispatchRequest): { settings?: { path: string; content: string }; report: RestrictionsReport } {
  const x = req.restrictions;
  const report: RestrictionsReport = { applied: [], not_enforced: [] };
  const hooks = claudeHooksSettings(req.sessionHooks);
  claudeHooksReport(req.sessionHooks, report);
  const hooksOnly = hooks ? { settings: { path: join(dirname(req.promptFile), "restrictions.settings.json"), content: JSON.stringify({ hooks }, null, 2) }, report } : { report };
  if (!x?.enabled) return hooksOnly;
  const deny: string[] = [];
  for (const p of x.deny_read) deny.push(`Read(${p})`, `Edit(${p})`);
  if (x.deny_read.length) report.applied.push(`deny_read (${x.deny_read.length} patterns; Read/Edit/Write tools and cat/head/tail in Bash, not scripts such as python or node)`);
  const settings: Record<string, unknown> = {};
  if (req.permission === "read-write") {
    for (const c of x.deny_commands) deny.push(`Bash(${c} *)`);
    if (x.deny_commands.length) report.applied.push(`deny_commands (${x.deny_commands.length})`);
    if (x.sandbox) {
      settings.sandbox = { enabled: true, allowUnsandboxedCommands: false, failIfUnavailable: true };
      report.applied.push("sandbox (the session fails to start if the platform has none, e.g. native Windows)");
    }
  }
  if (!deny.length && !Object.keys(settings).length) return hooksOnly;
  settings.permissions = { deny };
  if (hooks) settings.hooks = hooks;
  return { settings: { path: join(dirname(req.promptFile), "restrictions.settings.json"), content: JSON.stringify(settings, null, 2) }, report };
}

const onWindowsNpx = (command: string) => process.platform === "win32" && command === "npx";

function launcher(s: { command: string; args: string[]; env?: Record<string, string> }) {
  const wrap = onWindowsNpx(s.command);
  return { command: wrap ? "cmd" : s.command, args: wrap ? ["/c", s.command, ...s.args] : s.args, ...(s.env ? { env: s.env } : {}) };
}

function claudeMcpServer(s: McpServerSpec) {
  return "url" in s ? { type: s.type, url: s.url, ...(s.headers ? { headers: s.headers } : {}) } : { type: "stdio", ...launcher(s) };
}

function mcpConfigFile(req: DispatchRequest, name: string, servers: Record<string, unknown>) {
  return { path: join(dirname(req.promptFile), name), content: JSON.stringify({ mcpServers: servers }, null, 2), secret: true };
}

function claudeMcp(req: DispatchRequest) {
  const project = Object.entries(req.projectMcp ?? {});
  const servers = [...Object.entries(req.mcp?.servers ?? {}), ...project];
  if (!servers.length) return { args: [] as string[], allow: [] as string[], files: [] };
  const file = mcpConfigFile(req, "mcp.claude.json", Object.fromEntries(servers.map(([k, v]) => [k, claudeMcpServer(v)])));
  const allow = project.flatMap(([k, v]) => (v.tools?.length ? v.tools.map((t) => `mcp__${k}__${t}`) : [`mcp__${k}`]));
  return { args: ["--mcp-config", file.path], allow, files: [file] };
}

const claude: Platform = {
  id: "claude", label: "Claude Code", command: "claude", enforcesReadOnly: true, promptVia: "stdin", supportsAddDir: true, loadsRepoInstructions: true, mcp_client: true, passesProjectMcp: true,
  build(req, ov) {
    const args = ["-p", "--output-format", "json"];
    if (req.model ?? ov.model) args.push("--model", (req.model ?? ov.model)!);
    for (const d of req.extraReadRoots) args.push("--add-dir", d);
    const mcp = claudeMcp(req);
    if (req.permission === "read-only") {
      const tools = req.readOnlyTools ?? DEFAULT_READ_ONLY_TOOLS;
      args.push("--allowedTools", [...tools.allow, ...mcp.allow].join(","), "--disallowedTools", tools.deny.join(","));
    } else {
      args.push("--permission-mode", "acceptEdits", "--allowedTools", ["Bash", "Read", "Grep", "Glob", "Edit", "Write", ...mcp.allow].join(","));
    }
    args.push(...mcp.args);
    const r = claudeRestrictions(req);
    if (r.settings) args.push("--settings", r.settings.path);
    return { command: ov.command ?? "claude", args: [...args, ...(ov.extra_args ?? [])], stdin: req.prompt, files: r.settings || mcp.files.length ? [...(r.settings ? [r.settings] : []), ...mcp.files] : undefined, restrictions: r.report };
  },
  parseOutput(out) {
    const text = attempt(() => { const j = JSON.parse(out); return typeof j.result === "string" ? j.result : undefined; });
    return text ?? out;
  },
  parseUsage(out) {
    try {
      const j = JSON.parse(out);
      const u = j.usage;
      if (!u || typeof u.output_tokens !== "number") return null;
      const input = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
      return { input_tokens: input, output_tokens: u.output_tokens, ...(typeof j.total_cost_usd === "number" ? { cost_usd: j.total_cost_usd } : {}) };
    } catch { return null; }
  },
};

function copilotMcpServer(s: McpServerSpec) {
  const tools = s.tools?.length ? s.tools : ["*"];
  return "url" in s ? { type: s.type, url: s.url, ...(s.headers ? { headers: s.headers } : {}), tools } : { type: "local", ...launcher(s), tools };
}

const copilotToolRef = (r: McpToolRef) => (r.tool ? `${r.server}(${r.tool})` : r.server);

const copilot: Platform = {
  id: "copilot", label: "GitHub Copilot CLI", command: "copilot", enforcesReadOnly: true, promptVia: "arg", supportsAddDir: true, loadsRepoInstructions: true, mcp_client: true, passesProjectMcp: true,
  build(req, ov, promptArg) {
    const args = ["-p", promptArg, "--silent", "--no-color", "--no-ask-user"];
    if (req.model ?? ov.model) args.push("--model", (req.model ?? ov.model)!);
    for (const d of req.extraReadRoots) args.push("--add-dir", d);
    if (req.permission !== "read-write") args.push("--deny-tool", "write", "--deny-tool", "shell");
    else args.push("--allow-all-tools");
    const files: { path: string; content: string; secret?: boolean }[] = [];
    if (req.mcp) {
      for (const r of req.mcp.allow) args.push("--allow-tool", copilotToolRef(r));
      for (const r of req.mcp.deny) args.push("--deny-tool", copilotToolRef(r));
      if (Object.keys(req.mcp.servers).length) {
        const file = join(dirname(req.promptFile), "mcp.session.json");
        const mcpServers = Object.fromEntries(Object.entries(req.mcp.servers).map(([k, v]) => [k, copilotMcpServer(v)]));
        files.push({ path: file, content: JSON.stringify({ mcpServers }, null, 2) });
        args.push("--additional-mcp-config", `@${file}`);
      }
    }
    const project = Object.entries(req.projectMcp ?? {});
    if (project.length) {
      for (const [name, s] of project) for (const tool of s.tools?.length ? s.tools : [undefined]) args.push("--allow-tool", copilotToolRef({ server: name, tool }));
      const file = mcpConfigFile(req, "mcp.project.json", Object.fromEntries(project.map(([k, v]) => [k, copilotMcpServer(v)])));
      files.push(file);
      args.push("--additional-mcp-config", `@${file.path}`);
    }
    const x = req.restrictions;
    const report: RestrictionsReport = { applied: [], not_enforced: [] };
    if (x?.enabled) {
      for (const p of x.deny_read) args.push("--deny-tool", `read(${p})`, "--deny-tool", `write(${p})`);
      if (x.deny_read.length) report.applied.push(`deny_read (${x.deny_read.length} patterns; Copilot's file tools only, not shell commands)`);
      if (req.permission === "read-write") {
        for (const c of x.deny_commands) args.push("--deny-tool", `shell(${c})`);
        if (x.deny_commands.length) report.applied.push(`deny_commands (${x.deny_commands.length}; matched by command and first subcommand)`);
        if (x.sandbox) {
          args.push("--sandbox");
          report.applied.push("sandbox (--sandbox: shell commands confined to the working directory; files inside it, secrets too, stay readable)");
        }
      }
    }
    unsupportedHooksReport(req.sessionHooks, report, "Copilot reads hooks from files this tool never edits");
    return { command: ov.command ?? "copilot", args: [...args, ...(ov.extra_args ?? [])], files: files.length ? files : undefined, restrictions: report };
  },
  parseOutput: (o) => o,
};

const cursor: Platform = {
  id: "cursor", label: "Cursor Agent CLI", command: "cursor-agent", enforcesReadOnly: false, promptVia: "arg", supportsAddDir: false, loadsRepoInstructions: true,
  noMcpReason: "its headless CLI loads MCP servers only from .cursor/mcp.json files, which this tool never edits, and has no way to limit a session to an allow list of tools, so a browser worker could reach this tool's own MCP tools",
  build(req, ov, promptArg) {
    const args = ["-p", promptArg, "--output-format", "text", "--trust"];
    if (req.model ?? ov.model) args.push("--model", (req.model ?? ov.model)!);
    if (req.permission === "read-write") args.push("--force");
    const x = req.restrictions;
    const report: RestrictionsReport = { applied: [], not_enforced: [] };
    if (x?.enabled) {
      if (req.permission === "read-write" && x.sandbox) { args.push("--sandbox", "enabled"); report.applied.push("sandbox (--sandbox enabled)"); }
      if (x.deny_read.length) report.not_enforced.push("deny_read: Cursor only reads deny rules from its own config files; add Read(...) entries to ~/.cursor/cli-config.json yourself");
      if (req.permission === "read-write" && x.deny_commands.length) report.not_enforced.push("deny_commands: same, add Shell(...) entries to Cursor's config");
    }
    unsupportedHooksReport(req.sessionHooks, report, "Cursor reads hooks from files this tool never edits");
    return { command: ov.command ?? "cursor-agent", args: [...args, ...(ov.extra_args ?? [])], restrictions: report };
  },
  parseOutput: (o) => o,
};

function codexEvents(out: string): any[] {
  return out.split(/\r?\n/).flatMap((line) => {
    const t = line.trim();
    return t.startsWith("{") ? (attempt(() => [JSON.parse(t)]) ?? []) : [];
  });
}

const codex: Platform = {
  id: "codex", label: "OpenAI Codex CLI", command: "codex", enforcesReadOnly: false, promptVia: "stdin", supportsAddDir: false, loadsRepoInstructions: false,
  noMcpReason: "this adapter does not configure MCP servers or an allow list of tools for it",
  build(req, ov) {
    const args = ["exec", "--json", "--sandbox", req.permission === "read-write" ? "workspace-write" : "read-only"];
    if (req.model ?? ov.model) args.push("--model", (req.model ?? ov.model)!);
    const x = req.restrictions;
    const report: RestrictionsReport = { applied: [], not_enforced: [] };
    if (x?.enabled) {
      if (req.permission === "read-write" && x.sandbox) report.applied.push("sandbox (--sandbox workspace-write)");
      if (x.deny_read.length) report.not_enforced.push("deny_read: no per-file deny rules are passed to Codex; its sandbox does not hide files inside the work folder");
      if (req.permission === "read-write" && x.deny_commands.length) report.not_enforced.push("deny_commands: no command deny rules are passed to Codex");
    }
    unsupportedHooksReport(req.sessionHooks, report, "this adapter does not pass hooks to Codex");
    return { command: ov.command ?? "codex", args: [...args, ...(ov.extra_args ?? []), "-"], stdin: req.prompt, restrictions: report };
  },
  parseOutput(out) {
    const messages = codexEvents(out).filter((e) => e?.type === "item.completed" && e.item?.type === "agent_message" && typeof e.item.text === "string");
    return messages.length ? messages[messages.length - 1].item.text : out;
  },
  parseUsage(out) {
    const done = codexEvents(out).filter((e) => e?.type === "turn.completed" && e.usage && typeof e.usage.output_tokens === "number");
    if (!done.length) return null;
    return {
      input_tokens: done.reduce((n, e) => n + (e.usage.input_tokens ?? 0), 0),
      output_tokens: done.reduce((n, e) => n + e.usage.output_tokens + (e.usage.reasoning_output_tokens ?? 0), 0),
    };
  },
};

const generic: Platform = {
  id: "generic", label: "Custom CLI", command: "", enforcesReadOnly: false, promptVia: "stdin", supportsAddDir: false, loadsRepoInstructions: false,
  build(req, ov, promptArg) {
    if (!ov.command) throw new Error("generic platform needs platforms.<id>.command in config.json");
    const sub = (s: string) =>
      s.replaceAll("{prompt}", promptArg).replaceAll("{prompt_file}", req.promptFile).replaceAll("{mode}", req.label ?? "")
        .replaceAll("{model}", req.model ?? ov.model ?? "").replaceAll("{project_root}", req.projectRoot);
    const x = req.restrictions;
    const report: RestrictionsReport = { applied: [], not_enforced: [] };
    if (x?.enabled && (x.deny_read.length || (req.permission === "read-write" && (x.deny_commands.length || x.sandbox)))) report.not_enforced.push("a custom CLI has no restriction support here: secret-file and command rules, and the sandbox, are not applied");
    unsupportedHooksReport(req.sessionHooks, report, "a custom CLI has no hook support here");
    return { command: ov.command, args: (ov.args ?? []).map(sub), stdin: (ov.prompt_via ?? "stdin") === "stdin" ? req.prompt : undefined, restrictions: report };
  },
  parseOutput: (o) => o,
};

export const PLATFORMS: Record<string, Platform> = { claude, copilot, cursor, codex, generic };

export function promptAccessRequest(req: DispatchRequest, platform: Platform, promptVia: "stdin" | "arg" | "file"): DispatchRequest {
  if (promptVia !== "file" || !platform.supportsAddDir) return req;
  const promptDir = dirname(req.promptFile);
  if (req.extraReadRoots.includes(promptDir)) return req;
  return { ...req, extraReadRoots: [...req.extraReadRoots, promptDir] };
}

export function resolvePlatform(id: string, cfgPlatforms: Record<string, PlatformOverride>): { platform: Platform; override: PlatformOverride } {
  const override = cfgPlatforms[id] ?? {};
  const base = PLATFORMS[id];
  if (base) return { platform: id === "generic" ? { ...base, mcp_client: override.mcp_client } : base, override };
  if (!override.command) throw new Error(`unknown platform '${id}': built-ins are ${Object.keys(PLATFORMS).filter((p) => p !== "generic").join(", ")}; or declare it in config.json with a command`);
  return { platform: { ...generic, id, label: id, promptVia: override.prompt_via ?? "stdin", mcp_client: override.mcp_client }, override };
}

export function mcpClientPlatforms(cfgPlatforms: Record<string, PlatformOverride>): string[] {
  const ids = new Set(Object.values(PLATFORMS).filter((p) => p.mcp_client).map((p) => p.id));
  for (const [id, ov] of Object.entries(cfgPlatforms)) if (ov.mcp_client && (!PLATFORMS[id] || id === "generic")) ids.add(id);
  return [...ids];
}

const LIMIT_PATTERNS = [
  /usage limit (reached|exceeded)/i,
  /(rate|request|token) limit (reached|exceeded|hit)/i,
  /exceeded (your|the) (\w+ )?(quota|limit|rate limit)/i,
  /(out of|no more|used all) (premium )?(requests|quota|credits)/i,
  /quota (exceeded|exhausted|reached)/i,
  /too many requests/i,
  /rate[_ ]limit(ed)?[_ ]?(error|exceeded)/i,
  /(monthly|daily|weekly) limit/i,
  /resource_exhausted/i,
];
const TAIL = 2000;

export function detectLimit(out: string, err: string, override: PlatformOverride = {}): boolean {
  const text = `${err.slice(-TAIL)}\n${out.slice(-TAIL)}`;
  const extra = (override.limit_patterns ?? []).flatMap((p) => { try { return [new RegExp(p, "i")]; } catch { return []; } });
  return [...LIMIT_PATTERNS, ...extra].some((re) => re.test(text));
}
