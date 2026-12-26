import { basename, resolve } from "node:path";
import { normRoot } from "../shared/paths.js";
import { readRawConfig, writeRawConfig } from "./config-store.js";
import { projectConfig } from "./config.js";
import { redactSecrets } from "./redact.js";
import type { McpServerSpec } from "../ai-runtime-adapter/platforms/platforms.js";

export const MCP_SESSIONS = ["analysis", "review", "coding", "test", "e2e"] as const;
export type McpSession = (typeof MCP_SESSIONS)[number];
export const MCP_TRANSPORTS = ["http", "sse", "stdio"] as const;
export type McpTransport = (typeof MCP_TRANSPORTS)[number];

export interface ProjectMcpServer {
  transport: McpTransport;
  url?: string;
  headers?: Record<string, string>;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  sessions?: McpSession[];
  tools?: string[];
  use?: string;
}

export type ProjectMcpServers = Record<string, ProjectMcpServer>;

const RESERVED = ["workflow-state", "dispatch", "playwright"];
const NAME = /^[A-Za-z0-9_-]{1,40}$/;
const VARIABLE = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

export function findProject(cfg: any, nameOrPath: string): string {
  const keys = Object.keys(cfg.projects ?? {});
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const byPath = keys.find((k) => same(normRoot(k), normRoot(resolve(nameOrPath))));
  if (byPath) return byPath;
  const byName = keys.filter((k) => same(basename(normRoot(k)), nameOrPath));
  if (byName.length === 1) return byName[0];
  if (byName.length > 1) throw new Error(`'${nameOrPath}' matches several projects; give the path: ${byName.join(", ")}`);
  throw new Error(`'${nameOrPath}' is not a registered project; add it first: sdlc-orchestrator repos add <path>. Registered: ${keys.join(", ") || "(none)"}`);
}

function validate(name: string, s: ProjectMcpServer): void {
  if (!NAME.test(name)) throw new Error("server name: 1-40 letters, digits, - or _");
  if (RESERVED.includes(name.toLowerCase())) throw new Error(`'${name}' is used by this tool; choose another name`);
  if (!MCP_TRANSPORTS.includes(s.transport)) throw new Error(`transport: expected ${MCP_TRANSPORTS.join(", ")}`);
  if (s.transport === "stdio") {
    if (!s.command) throw new Error("a stdio server needs a command after --");
    if (s.url || s.headers) throw new Error("--header and a URL apply to http and sse servers only");
  } else {
    if (!s.url || !/^(https?:\/\/|\$\{)/i.test(s.url)) throw new Error(`a ${s.transport} server needs an http(s) URL`);
    if (s.command || s.env) throw new Error("--env and a command apply to stdio servers only");
  }
  const badSession = s.sessions?.find((x) => !MCP_SESSIONS.includes(x));
  if (badSession) throw new Error(`unknown session '${badSession}'. Sessions: ${MCP_SESSIONS.join(", ")}`);
  const badTool = s.tools?.find((t) => !/^[A-Za-z0-9_.-]+$/.test(t));
  if (badTool) throw new Error(`invalid tool name '${badTool}'`);
}

export function addMcpServer(project: string, name: string, server: ProjectMcpServer): { project_root: string; name: string } {
  validate(name, server);
  const cfg = readRawConfig();
  const key = findProject(cfg, project);
  const holder = cfg.projects[key];
  holder.mcp_servers ??= {};
  if (holder.mcp_servers[name]) throw new Error(`an MCP server named '${name}' already exists for ${key}; remove it first`);
  holder.mcp_servers[name] = server;
  writeRawConfig(cfg);
  return { project_root: key, name };
}

export function removeMcpServer(project: string, name: string): { project_root: string; removed: boolean } {
  const cfg = readRawConfig();
  const key = findProject(cfg, project);
  const servers = cfg.projects[key].mcp_servers;
  const removed = !!servers?.[name];
  if (removed) {
    delete servers[name];
    if (!Object.keys(servers).length) delete cfg.projects[key].mcp_servers;
    writeRawConfig(cfg);
  }
  return { project_root: key, removed };
}

const maskValue = (v: string) => (/^(Bearer |Basic |Token )?\$\{[A-Za-z_][A-Za-z0-9_]*\}$/i.test(v) ? v : `${/^(Bearer|Basic|Token) /i.exec(v)?.[0] ?? ""}***`);
const maskAll = (r: Record<string, string>) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, maskValue(v)]));
const maskUrl = (u: string) => redactSecrets(u.replace(/([?&][^=&#]+=)[^&#]+/g, "$1***")).text;

export function maskMcpServers(servers: ProjectMcpServers): ProjectMcpServers {
  return Object.fromEntries(Object.entries(servers).map(([name, s]) => [name, {
    ...s,
    ...(s.url ? { url: maskUrl(s.url) } : {}),
    ...(s.headers ? { headers: maskAll(s.headers) } : {}),
    ...(s.env ? { env: maskAll(s.env) } : {}),
    ...(s.args ? { args: s.args.map((a) => redactSecrets(a).text) } : {}),
  }]));
}

export function withMaskedMcp<T>(project: T): T {
  const servers = (project as { mcp_servers?: ProjectMcpServers } | undefined)?.mcp_servers;
  return servers ? { ...project, mcp_servers: maskMcpServers(servers) } : project;
}

export function listMcpServers(project?: string): { project_root: string; servers: ProjectMcpServers }[] {
  const cfg = readRawConfig();
  const keys = project ? [findProject(cfg, project)] : Object.keys(cfg.projects ?? {});
  return keys.map((k) => ({ project_root: k, servers: maskMcpServers(cfg.projects[k].mcp_servers ?? {}) })).filter((g) => Object.keys(g.servers).length);
}

export function mcpServersFor(root: string, session: McpSession): [string, ProjectMcpServer][] {
  const servers: ProjectMcpServers = projectConfig(root)?.mcp_servers ?? {};
  return Object.entries(servers).filter(([, s]) => !s.sessions?.length || s.sessions.includes(session));
}

export function mcpNotes(root: string, session: McpSession): string | null {
  const lines = mcpServersFor(root, session).map(([name, s]) => `- ${name}${s.tools?.length ? ` (only these tools: ${s.tools.join(", ")})` : ""}: ${s.use?.trim() || "use its tools when they help with this task."}`);
  return lines.length ? lines.join("\n") : null;
}

export function mcpSpecs(root: string, session: McpSession): Record<string, McpServerSpec> {
  return Object.fromEntries(mcpServersFor(root, session).map(([name, s]) => {
    const expand = (v: string) => v.replace(VARIABLE, (_, variable) => {
      const value = process.env[variable];
      if (value === undefined) throw new Error(`MCP server '${name}' needs the environment variable ${variable}, which is not set for this server process. Set it and reload your tool.`);
      return value;
    });
    const expandAll = (r: Record<string, string>) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, expand(v)]));
    const tools = s.tools?.length ? { tools: s.tools } : {};
    if (s.transport === "stdio") return [name, { command: s.command!, args: (s.args ?? []).map(expand), ...(s.env ? { env: expandAll(s.env) } : {}), ...tools }];
    return [name, { type: s.transport, url: expand(s.url!), ...(s.headers ? { headers: expandAll(s.headers) } : {}), ...tools }];
  }));
}
