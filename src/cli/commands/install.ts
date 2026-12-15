import { readFileSync, writeFileSync, mkdirSync, existsSync, copyFileSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { dataDir } from "../../shared/paths.js";
import { parseJsonc } from "../../shared/jsonc.js";
import { DEFAULT_BRANCH_PATTERN } from "../../config/config.js";
import { trustCopilotFolder } from "../../ai-runtime-adapter/platforms/copilot-trust.js";
import { fwd, optionOf } from "../args.js";
import { HELP } from "../help.js";
import { checkModelGroup } from "../../config/config-edit.js";
import { policyPath, refreshPolicyFile } from "../../plugins/sdlc/workflow/policy.js";

const here = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

export function installCommand(argv: string[]): void {
  const opt = (n: string) => optionOf(argv, n);
  const flag = (n: string) => argv.includes(`--${n}`);

  const target = opt("target");
  const repoArgs = argv.flatMap((a, i) => (a === "--repo" && argv[i + 1] ? [resolve(argv[i + 1])] : []));
  const modeRaw = opt("mode") ?? opt("scope") ?? "global";
  const scope: "user" | "repo" = modeRaw === "repo" ? "repo" : "user";
  let repo: string | undefined;
  const dry = flag("dry-run");
  const fail = (m: string): never => { console.error(`error: ${m}\n\n${HELP}`); process.exit(1); };

  if (target === "copilot") fail("--target copilot is not supported; use copilot-cli");
  if (!target || !["copilot-cli", "claude", "cursor", "all"].includes(target)) fail("--target must be copilot-cli, claude, cursor or all");
  if (!/^(global|user|repo)$/.test(modeRaw)) fail("--mode must be global or repo");
  if (scope === "repo" && !repoArgs.length) fail("--mode repo needs --repo <path>");
  for (const r of repoArgs) if (!existsSync(r)) fail(`repo path does not exist: ${r}`);

  const INLINE_SKILLS = ["triage-task", "jira-intake", "github-issue-intake", "edge-case-review"];
  const inlineSkills = INLINE_SKILLS.map((n) =>
    readFileSync(join(here, "orchestrator-agent", "skills", n, "SKILL.md"), "utf8").replace(/^---[\s\S]*?---\s*/, "")
  ).join("\n\n");
  const prompt =
    readFileSync(join(here, "orchestrator-agent", "SYSTEM_PROMPT.md"), "utf8") +
    "\n\n# Built-in skills (already loaded below)\nThe skills named in this prompt (`triage-task`, `jira-intake`, `github-issue-intake`, `edge-case-review`) are written out in full here. " +
    "Never search the repository or disk for skill files, and never ask the user for them. The repository's own skills are used by dispatched coding sessions, not by you.\n\n" +
    inlineSkills;
  const servers = {
    "workflow-state": { command: "node", args: [fwd(join(here, "dist", "mcp", "workflow", "server.js"))] },
    dispatch: { command: "node", args: [fwd(join(here, "dist", "mcp", "dispatch", "server.js"))] },
  };

  const integrations = !flag("no-integrations");
  const jiraKey = opt("jira-server") ?? "com.atlassian/atlassian-mcp-server";
  const githubKey = opt("github-server") ?? "io.github.github/github-mcp-server";
  const remote: Record<string, any> = {
    [jiraKey]: { url: "https://mcp.atlassian.com/v2/mcp" },
    [githubKey]: { url: "https://api.githubcopilot.com/mcp/" },
  };

  const tokenEnv = opt("github-token-env");
  function githubToken(): string | undefined {
    if (tokenEnv) {
      const v = process.env[tokenEnv];
      if (!v) fail(`environment variable ${tokenEnv} is empty`);
      return v;
    }
    const r = spawnSync("gh auth token", { shell: true, stdio: "pipe", encoding: "utf8" });
    return r.status === 0 ? r.stdout.trim() || undefined : undefined;
  }

  function write(file: string, content: string) {
    console.log(`${dry ? "[dry-run] would write" : "wrote"} ${file}`);
    if (dry) return;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  }

  function mergeMcp(file: string, withType: boolean, cli = false, bearer?: string) {
    const entries: Record<string, any> = Object.fromEntries(
      Object.entries(servers).map(([k, v]) => [k, cli ? { type: "local", ...v, tools: ["*"] } : withType ? { type: "stdio", ...v } : v])
    );
    const extra = integrations
      ? Object.fromEntries(Object.entries(remote).map(([k, v]) => [k, cli ? { type: "http", ...v, tools: ["*"] } : withType ? { type: "http", ...v } : v]))
      : {};
    let cfg: any = {};
    if (existsSync(file)) {
      const parsed = parseJsonc(readFileSync(file, "utf8"));
      if (!parsed) {
        console.log(`! ${file} is not valid JSON; left untouched. Add this under "mcpServers":\n${JSON.stringify(entries, null, 2)}`);
        return;
      }
      cfg = parsed.data;
      if (!dry) copyFileSync(file, `${file}.bak`);
      if (parsed.hadComments) console.log(`! ${file} contained comments; they are not preserved (original saved as ${file}.bak)`);
    }
    const existing = cfg.mcpServers ?? {};
    const add = Object.fromEntries(Object.entries(extra).filter(([k]) => !(k in existing)));
    cfg.mcpServers = { ...existing, ...add, ...entries };
    if (bearer && integrations) {
      const current = cfg.mcpServers[githubKey] ?? (withType ? { type: "http", ...remote[githubKey] } : remote[githubKey]);
      cfg.mcpServers[githubKey] = { ...current, headers: { Authorization: `Bearer ${bearer}`, ...(current.headers ?? {}) } };
    }
    write(file, JSON.stringify(cfg, null, 2));
  }

  function installCopilotCli() {
    for (const r of repoArgs) {
      if (trustCopilotFolder(r, { dryRun: dry }))
        console.log(`${dry ? "[dry-run] would trust" : "trusted"} Copilot CLI folder ${fwd(resolve(r))}`);
    }
    const agent = `---\ndescription: SDLC orchestrator. Triages tasks and drives requirement, design, plan, implementation, test and review across AI platforms.\n---\n${prompt}`;
    const dir = join(process.env.COPILOT_HOME ?? join(homedir(), ".copilot"));
    write(join(dir, "agents", "sdlc-orchestrator.agent.md"), agent);
    mergeMcp(join(dir, "mcp-config.json"), true, true);
  }

  function installClaude() {
    const agent = `---\nname: sdlc-orchestrator\ndescription: SDLC orchestrator. Use to start, resume or inspect tasks that move through requirement, design, plan, implementation, test and review.\ndisallowedTools: Edit, Write, NotebookEdit\n---\n${prompt}`;
    if (scope === "repo") {
      write(join(repo!, ".claude", "agents", "sdlc-orchestrator.md"), agent);
      mergeMcp(join(repo!, ".mcp.json"), false, false, tokenEnv ? `\${${tokenEnv}}` : undefined);
      return;
    }
    write(join(homedir(), ".claude", "agents", "sdlc-orchestrator.md"), agent);
    registerClaudeUserServers();
  }

  function registerClaudeUserServers() {
    const run = (cmd: string) => spawnSync(cmd, { shell: true, stdio: "pipe", encoding: "utf8" });
    const claudeName = (key: string) => key.split("/").pop()!.replace(/[^A-Za-z0-9_-]/g, "-").replace(/-mcp-server$/, "");
    const commands = Object.entries(servers).map(([k, v]) => ({
      name: k,
      keep: false,
      remove: `claude mcp remove --scope user ${k}`,
      add: `claude mcp add --scope user ${k} -- ${v.command} "${v.args[0]}"`,
    }));
    const token = integrations ? githubToken() : undefined;
    if (integrations) {
      for (const [key, v] of Object.entries(remote)) {
        const name = claudeName(key);
        const auth = key === githubKey && token;
        const add = `claude mcp add --transport http --scope user ${name} ${v.url}`;
        commands.push({
          name,
          keep: !auth,
          remove: auth ? `claude mcp remove --scope user ${name}` : "",
          add: auth ? `${add} --header "Authorization: Bearer ${token}"` : add,
        });
      }
    }
    const shown = (cmd: string) => (token ? cmd.split(token).join("***") : cmd);
    if (dry) {
      for (const c of commands) console.log(`[dry-run] would run ${shown(c.add)}`);
      return;
    }
    if (run("claude --version").status !== 0) {
      console.log(`! the claude command was not found, so the MCP servers were not registered. Install Claude Code, then run:\n  ${commands.map((c) => shown(c.add)).join("\n  ")}`);
      return;
    }
    for (const c of commands) {
      if (c.keep && run(`claude mcp get ${c.name}`).status === 0) {
        console.log(`kept existing MCP server ${c.name} in Claude Code`);
        continue;
      }
      if (c.remove) run(c.remove);
      const added = run(c.add);
      if (added.status === 0) console.log(`registered MCP server ${c.name} in Claude Code (user scope)`);
      else console.log(`! could not register ${c.name}: ${shown((added.stderr || added.stdout || "").trim())}\n  run: ${shown(c.add)}`);
    }
    if (integrations) console.log(token ? "GitHub is registered with your token. Jira needs a one-time sign-in: open Claude Code and run /mcp." : "No GitHub token found (run `gh auth login` or pass --github-token-env <VAR>), so the GitHub server has no login. Jira needs a one-time sign-in: open Claude Code and run /mcp.");
  }

  function installCursor() {
    mergeMcp(join(homedir(), ".cursor", "mcp.json"), false, false, integrations ? githubToken() : undefined);
    const agent = `---\nname: sdlc-orchestrator\ndescription: SDLC orchestrator. Use proactively, and always, for any ticket, story, bug, feature request or task that should move through requirement, design, plan, implementation, test and review, and whenever the user mentions a task id, a Jira key or the sdlc workflow. Triages tasks and drives the stages across AI platforms.\n---\n${prompt}`;
    write(join(homedir(), ".cursor", "agents", "sdlc-orchestrator.md"), agent);
  }

  function refreshPolicy() {
    try {
      const r = refreshPolicyFile({ dryRun: dry });
      if (!r.changed) console.log(`policy.json is up to date (${policyPath()})`);
      else console.log(`${dry ? "[dry-run] would update" : "updated"} policy.json: ${r.added.join(", ")}${r.backup ? ` (previous copy: ${r.backup})` : ""}`);
    } catch (e: any) {
      console.error(`policy.json was not updated: ${e.message}`);
      process.exitCode = 1;
    }
  }

  function writeConfig() {
    const dp = opt("platform"), tc = opt("test-command");
    const file = join(dataDir(), "config.json");
    const cfg = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : { default_platform: "claude", platforms: {} };
    const seed = cfg.branch_pattern === undefined;
    if (seed) cfg.branch_pattern = DEFAULT_BRANCH_PATTERN;
    const tiers = (["small", "medium", "large"] as const).flatMap((t) => { const v = opt(t); return v ? [[t, v] as const] : []; });
    if (!seed && !dp && !repoArgs.length && !tiers.length) return;
    for (const [tier, spec] of tiers) {
      try { cfg.model_groups = { ...(cfg.model_groups ?? {}), [tier]: checkModelGroup(tier, spec.split(",").map((x) => x.trim()).filter(Boolean), cfg) }; }
      catch (e: any) { fail(`--${tier}: ${e.message}`); }
    }
    for (const r of repoArgs) {
      cfg.projects = cfg.projects ?? {};
      cfg.projects[fwd(r)] = {
        ...(cfg.projects[fwd(r)] ?? {}),
        ...(tc ? { test_command: tc } : {}),
      };
      console.log(`registered repo ${fwd(r)}`);
    }
    if (dp) cfg.default_platform = dp;
    write(file, JSON.stringify(cfg, null, 2));
  }

  if (!existsSync(join(here, "dist", "mcp", "workflow", "server.js"))) fail("project is not built; run `npm run build` first");
  const targets = target === "all" ? ["copilot-cli", "claude", "cursor"] : [target!];
  const fns = { "copilot-cli": installCopilotCli, claude: installClaude, cursor: installCursor } as Record<string, () => void>;
  const userGlobalTargets = new Set(["copilot-cli", "cursor"]);
  for (const t of targets) {
    if (!userGlobalTargets.has(t) && scope === "repo") {
      for (const r of repoArgs) { repo = r; console.log(`\n== ${t} (repo: ${r}) ==`); fns[t](); }
    } else {
      console.log(`\n== ${t} (global) ==`);
      repo = undefined;
      fns[t]();
    }
  }
  writeConfig();
  refreshPolicy();
  console.log("\nDone. Start a new session, then use the sdlc-orchestrator agent (Claude Code: subagent; Cursor: @sdlc-orchestrator; Copilot CLI: agent).\nIf an older install left an 'orchestrator' agent behind (orchestrator.md, orchestrator.agent.md or orchestrator-agent.md in the agents folder), delete it.");
}
