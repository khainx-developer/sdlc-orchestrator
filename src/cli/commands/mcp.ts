import { addMcpServer, listMcpServers, removeMcpServer, MCP_SESSIONS, type McpSession, type McpTransport } from "../../config/config-edit.js";

const USAGE = `usage: mcp add [--transport http|sse] <name> <url> --project <name|path> [--header "Name: value"]...
       mcp add --transport stdio <name> --project <name|path> [--env KEY=value]... -- <command> [args...]
       optional: [--sessions ${MCP_SESSIONS.join(",")}] [--tools a,b] [--use "when to use it"]
       mcp list [--project <name|path>]
       mcp remove <name> --project <name|path>`;

const FLAGS = ["transport", "project", "repo", "header", "env", "sessions", "tools", "use"];

function fail(msg: string): never { console.error(msg); process.exit(1); }

function parse(argv: string[]) {
  const end = argv.indexOf("--");
  const head = end < 0 ? argv : argv.slice(0, end);
  const command = end < 0 ? [] : argv.slice(end + 1);
  const flags: Record<string, string[]> = {};
  const positional: string[] = [];
  for (let i = 0; i < head.length; i++) {
    if (!head[i].startsWith("--")) { positional.push(head[i]); continue; }
    const name = head[i].slice(2);
    if (!FLAGS.includes(name)) fail(`unknown option --${name}\n${USAGE}`);
    if (head[i + 1] === undefined) fail(`--${name} needs a value`);
    (flags[name] ??= []).push(head[++i]);
  }
  const one = (name: string) => flags[name]?.at(-1);
  return { positional, command, flags, one, project: one("project") ?? one("repo") };
}

function pairs(values: string[] | undefined, separator: string, example: string): Record<string, string> | undefined {
  if (!values) return undefined;
  return Object.fromEntries(values.map((v) => {
    const i = v.indexOf(separator);
    if (i < 1) fail(`expected ${example}`);
    return [v.slice(0, i).trim(), v.slice(i + 1).trim()];
  }));
}

const list = (v: string | undefined) => v?.split(",").map((s) => s.trim()).filter(Boolean);

function add(a: ReturnType<typeof parse>): void {
  const [name, url, ...extra] = a.positional;
  if (!name || extra.length || !a.project) fail(USAGE);
  const transport = (a.one("transport") ?? (a.command.length ? "stdio" : "http")) as McpTransport;
  const headers = pairs(a.flags.header, ":", '--header "Name: value"');
  const env = pairs(a.flags.env, "=", "--env KEY=value");
  const [command, ...args] = a.command;
  const sessions = list(a.one("sessions")) as McpSession[] | undefined;
  const tools = list(a.one("tools"));
  const use = a.one("use");
  const r = addMcpServer(a.project, name, {
    transport, ...(url ? { url } : {}), ...(headers ? { headers } : {}), ...(command ? { command, args } : {}), ...(env ? { env } : {}),
    ...(sessions ? { sessions } : {}), ...(tools ? { tools } : {}), ...(use ? { use } : {}),
  });
  console.log(`${r.project_root}: MCP server '${r.name}' added. Claude Code and Copilot worker sessions use it from the next dispatch.`);
}

export function mcpCommand(argv: string[]): void {
  const [sub, ...rest] = argv;
  const a = parse(rest);
  try {
    if (sub === "add") add(a);
    else if (sub === "list") {
      const groups = listMcpServers(a.project);
      for (const g of groups) for (const [name, s] of Object.entries(g.servers)) console.log(`${g.project_root}: ${name}  ${JSON.stringify(s)}`);
      if (!groups.length) console.log("(no MCP servers)");
    } else if (sub === "remove" && a.positional.length === 1 && a.project) {
      const r = removeMcpServer(a.project, a.positional[0]);
      console.log(r.removed ? `${r.project_root}: MCP server '${a.positional[0]}' removed.` : `${r.project_root}: no MCP server named '${a.positional[0]}'.`);
    } else fail(USAGE);
  } catch (e: any) { fail(`error: ${e.message}`); }
}
