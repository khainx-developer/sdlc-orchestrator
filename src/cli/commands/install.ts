import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { TIERS } from "../../config/config.js";
import { policyPath, refreshPolicyFile } from "../../plugins/sdlc/workflow/policy.js";
import { runInstall } from "../../plugins/sdlc/install/install.js";
import { InstallError, type InstallOptions, type InstallTarget } from "../../plugins/sdlc/install/types.js";
import { optionOf } from "../args.js";
import { HELP } from "../help.js";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const ALL_TARGETS: InstallTarget[] = ["copilot-cli", "claude", "cursor"];

function shell(command: string) {
  const r = spawnSync(command, { shell: true, stdio: "pipe", encoding: "utf8" });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function parseOptions(argv: string[], fail: (m: string) => never): InstallOptions {
  const opt = (n: string) => optionOf(argv, n);
  const target = opt("target");
  const repos = argv.flatMap((a, i) => (a === "--repo" && argv[i + 1] ? [resolve(argv[i + 1])] : []));
  const modeRaw = opt("mode") ?? opt("scope") ?? "global";
  if (target === "copilot") fail("--target copilot is not supported; use copilot-cli");
  if (!target || ![...ALL_TARGETS, "all"].includes(target)) fail("--target must be copilot-cli, claude, cursor or all");
  if (!/^(global|user|repo)$/.test(modeRaw)) fail("--mode must be global or repo");
  const scope = modeRaw === "repo" ? "repo" : "user";
  if (scope === "repo" && !repos.length) fail("--mode repo needs --repo <path>");
  return {
    packageRoot,
    targets: target === "all" ? ALL_TARGETS : [target as InstallTarget],
    scope,
    repos,
    dryRun: argv.includes("--dry-run"),
    integrations: !argv.includes("--no-integrations"),
    jiraServerKey: opt("jira-server") ?? "com.atlassian/atlassian-mcp-server",
    githubServerKey: opt("github-server") ?? "io.github.github/github-mcp-server",
    githubTokenEnv: opt("github-token-env"),
    platform: opt("platform"),
    testCommand: opt("test-command"),
    tiers: TIERS.flatMap((tier) => { const spec = opt(tier); return spec ? [{ tier, spec }] : []; }),
  };
}

function refreshPolicy(dryRun: boolean): void {
  try {
    const r = refreshPolicyFile({ dryRun });
    if (!r.changed) console.log(`policy.json is up to date (${policyPath()})`);
    else console.log(`${dryRun ? "[dry-run] would update" : "updated"} policy.json: ${r.added.join(", ")}${r.backup ? ` (previous copy: ${r.backup})` : ""}`);
  } catch (e: any) {
    console.error(`policy.json was not updated: ${e.message}`);
    process.exitCode = 1;
  }
}

export function installCommand(argv: string[]): void {
  const fail = (m: string): never => { console.error(`error: ${m}\n\n${HELP}`); process.exit(1); };
  const options = parseOptions(argv, fail);
  try {
    runInstall(options, { shell, log: console.log });
  } catch (e) {
    if (e instanceof InstallError) fail(e.message);
    throw e;
  }
  refreshPolicy(options.dryRun);
  console.log("\nDone. Start a new session, then use the sdlc-orchestrator agent (Claude Code: subagent; Cursor: @sdlc-orchestrator; Copilot CLI: agent).\nIf an older install left an 'orchestrator' agent behind (orchestrator.md, orchestrator.agent.md or orchestrator-agent.md in the agents folder), delete it.");
}
