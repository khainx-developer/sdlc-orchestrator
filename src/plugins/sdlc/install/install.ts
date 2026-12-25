import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { homedir } from "node:os";
import { DEFAULT_BRANCH_PATTERN } from "../../../config/config.js";
import { BUILTIN_PLATFORM_IDS } from "../../../config/builtin-platforms.js";
import * as ce from "../../../config/config-edit.js";
import { trustCopilotFolder } from "../../../ai-factory-core/client.js";
import { agentFile, agentPrompt, claudeCommandFile, CLAUDE_COMMAND_NAME } from "./agent.js";
import { mergeMcp } from "./mcp-config.js";
import { registerClaudeUserServers } from "./claude-user.js";
import { InstallError, type InstallContext, type InstallDeps, type InstallOptions, type InstallTarget } from "./types.js";

const fwd = (p: string) => p.replaceAll("\\", "/");
const USER_GLOBAL_TARGETS = new Set<InstallTarget>(["copilot-cli", "cursor"]);

export const serverEntry = (packageRoot: string) => join(packageRoot, "dist", "mcp", "workflow", "server.js");

function context(o: InstallOptions, d: InstallDeps): InstallContext {
  const root = o.packageRoot;
  return {
    o, d,
    servers: {
      "workflow-state": { command: "node", args: [fwd(serverEntry(root))] },
      dispatch: { command: "node", args: [fwd(join(root, "dist", "mcp", "dispatch", "server.js"))] },
    },
    remote: {
      [o.jiraServerKey]: { url: "https://mcp.atlassian.com/v2/mcp" },
      [o.githubServerKey]: { url: "https://api.githubcopilot.com/mcp/" },
    },
    write(file, content) {
      d.log(`${o.dryRun ? "[dry-run] would write" : "wrote"} ${file}`);
      if (o.dryRun) return;
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, content);
    },
    githubToken() {
      if (o.githubTokenEnv) {
        const v = process.env[o.githubTokenEnv];
        if (!v) throw new InstallError(`environment variable ${o.githubTokenEnv} is empty`);
        return v;
      }
      const r = d.shell("gh auth token");
      return r.status === 0 ? r.stdout.trim() || undefined : undefined;
    },
  };
}

function installCopilotCli(c: InstallContext, prompt: string): void {
  for (const r of c.o.repos) {
    if (trustCopilotFolder(r, { dryRun: c.o.dryRun })) c.d.log(`${c.o.dryRun ? "[dry-run] would trust" : "trusted"} Copilot CLI folder ${fwd(resolve(r))}`);
  }
  const dir = process.env.COPILOT_HOME ?? join(homedir(), ".copilot");
  c.write(join(dir, "agents", "sdlc-orchestrator.agent.md"), agentFile("copilot-cli", prompt));
  mergeMcp(c, join(dir, "mcp-config.json"), true, true);
}

function installClaude(c: InstallContext, prompt: string, repo: string | undefined): void {
  const agent = agentFile("claude", prompt);
  if (c.o.scope === "repo") {
    c.write(join(repo!, ".claude", "agents", "sdlc-orchestrator.md"), agent);
    c.write(join(repo!, ".claude", "commands", `${CLAUDE_COMMAND_NAME}.md`), claudeCommandFile());
    mergeMcp(c, join(repo!, ".mcp.json"), false, false, c.o.githubTokenEnv ? `\${${c.o.githubTokenEnv}}` : undefined);
    return;
  }
  c.write(join(homedir(), ".claude", "agents", "sdlc-orchestrator.md"), agent);
  c.write(join(homedir(), ".claude", "commands", `${CLAUDE_COMMAND_NAME}.md`), claudeCommandFile());
  registerClaudeUserServers(c);
}

function installCursor(c: InstallContext, prompt: string): void {
  mergeMcp(c, join(homedir(), ".cursor", "mcp.json"), false, false, c.o.integrations ? c.githubToken() : undefined);
  c.write(join(homedir(), ".cursor", "agents", "sdlc-orchestrator.md"), agentFile("cursor", prompt));
}

function writeConfig(c: InstallContext): void {
  const { o, d } = c;
  const cfg = ce.readRawConfig();
  const seed = cfg.branch_pattern === undefined;
  if (!seed && !o.platform && !o.repos.length && !o.tiers.length) return;
  const groups = o.tiers.map(({ tier, spec }) => {
    try { return { tier, members: ce.checkModelGroup(tier, spec.split(",").map((x) => x.trim()).filter(Boolean), cfg) }; }
    catch (e: any) { throw new InstallError(`--${tier}: ${e.message}`); }
  });
  if (o.platform && ![...BUILTIN_PLATFORM_IDS, ...Object.keys(cfg.platforms ?? {})].includes(o.platform))
    throw new InstallError(`--platform: unknown platform '${o.platform}' (built in: ${BUILTIN_PLATFORM_IDS.join(", ")}; or declare it under platforms in config.json)`);
  for (const r of o.repos) d.log(`registered repo ${fwd(r)}`);
  const file = ce.configFile();
  if (o.dryRun) { d.log(`[dry-run] would write ${file}`); return; }
  if (seed) ce.updateSetting(undefined, "branch_pattern", DEFAULT_BRANCH_PATTERN);
  for (const g of groups) ce.setModelGroup(g.tier, g.members.map((m) => (m.model ? `${m.platform}:${m.model}` : m.platform)));
  for (const r of o.repos) {
    ce.addProject(r, { requireExists: false });
    if (o.testCommand) ce.updateSetting(r, "test_command", o.testCommand);
  }
  if (o.platform) ce.updateSetting(undefined, "default_platform", o.platform);
  d.log(`wrote ${file}`);
}

export function runInstall(o: InstallOptions, d: InstallDeps): void {
  for (const r of o.repos) if (!existsSync(r)) throw new InstallError(`repo path does not exist: ${r}`);
  const prompt = agentPrompt(o.packageRoot);
  const c = context(o, d);
  if (!existsSync(serverEntry(o.packageRoot))) throw new InstallError("project is not built; run `npm run build` first");
  for (const t of o.targets) {
    const run = (repo?: string) => ({ "copilot-cli": () => installCopilotCli(c, prompt), claude: () => installClaude(c, prompt, repo), cursor: () => installCursor(c, prompt) })[t]();
    if (!USER_GLOBAL_TARGETS.has(t) && o.scope === "repo") {
      for (const r of o.repos) { d.log(`\n== ${t} (repo: ${r}) ==`); run(r); }
    } else {
      d.log(`\n== ${t} (global) ==`);
      run();
    }
  }
  writeConfig(c);
}
