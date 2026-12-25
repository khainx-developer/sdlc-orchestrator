import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const home = mkdtempSync(join(tmpdir(), "sdlc-install-domain-"));
process.env.SDLC_DATA_DIR = home;
process.env.SDLC_CONFIG = join(home, "config.json");
process.env.HOME = home;
process.env.USERPROFILE = home;
process.env.COPILOT_HOME = join(home, ".copilot");

const { runInstall } = await import("../plugins/sdlc/install/install.js");
const { InstallError } = await import("../plugins/sdlc/install/types.js");
type Options = Parameters<typeof runInstall>[0];

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const repo = join(home, "my-api");
mkdirSync(repo);

const base = (over: Partial<Options> = {}): Options => ({
  packageRoot, targets: ["cursor"], scope: "user", repos: [], dryRun: false, integrations: false,
  jiraServerKey: "jira-test", githubServerKey: "github-test", tiers: [], ...over,
});

function run(o: Options, shell: (c: string) => { status: number | null; stdout: string; stderr: string } = () => ({ status: 1, stdout: "", stderr: "" })) {
  const lines: string[] = [];
  const commands: string[] = [];
  runInstall(o, { log: (l) => lines.push(l), shell: (c) => { commands.push(c); return shell(c); } });
  return { log: lines.join("\n"), commands };
}
const config = () => JSON.parse(readFileSync(process.env.SDLC_CONFIG!, "utf8"));

test("a cursor install writes the agent and MCP file under the home folder and seeds the branch pattern", () => {
  run(base());
  assert.match(readFileSync(join(home, ".cursor", "agents", "sdlc-orchestrator.md"), "utf8"), /^---\nname: sdlc-orchestrator/);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(home, ".cursor", "mcp.json"), "utf8")).mcpServers).sort(), ["dispatch", "workflow-state"]);
  assert.equal(typeof config().branch_pattern, "string");
});

test("a dry run writes no file and runs no shell command that changes anything", () => {
  const dry = mkdtempSync(join(tmpdir(), "sdlc-install-dry-"));
  process.env.USERPROFILE = dry;
  process.env.HOME = dry;
  const r = run(base({ targets: ["claude"], dryRun: true, integrations: true }));
  process.env.USERPROFILE = home;
  process.env.HOME = home;
  assert.match(r.log, /\[dry-run\] would run claude mcp add --scope user workflow-state/);
  assert.equal(existsSync(join(dry, ".claude")), false);
  assert.deepEqual(r.commands, ["gh auth token"]);
});

test("claude user scope: a missing claude command prints the commands and a token never shows in them", () => {
  const r = run(base({ targets: ["claude"], integrations: true }), (c) => (c === "gh auth token" ? { status: 0, stdout: "tok-123\n", stderr: "" } : { status: 1, stdout: "", stderr: "" }));
  assert.match(r.log, /the claude command was not found/);
  assert.doesNotMatch(r.log, /tok-123/);
  assert.equal(r.commands.filter((c) => c.startsWith("claude mcp add")).length, 0);
});

test("claude user scope: an existing unauthenticated server is kept and the others are registered", () => {
  const r = run(base({ targets: ["claude"], integrations: true }), (c) => (c === "gh auth token" ? { status: 1, stdout: "", stderr: "" } : { status: 0, stdout: "", stderr: "" }));
  assert.match(r.log, /kept existing MCP server jira-test in Claude Code/);
  assert.match(r.log, /registered MCP server workflow-state in Claude Code/);
  assert.match(r.log, /No GitHub token found/);
});

test("an empty github token variable is refused", () => {
  delete process.env.SDLC_TEST_EMPTY_TOKEN;
  assert.throws(() => run(base({ targets: ["cursor"], integrations: true, githubTokenEnv: "SDLC_TEST_EMPTY_TOKEN" })), (e: any) => e instanceof InstallError && /SDLC_TEST_EMPTY_TOKEN is empty/.test(e.message));
});

test("an MCP file that is not JSON is left untouched and an existing one is backed up", () => {
  const file = join(home, ".cursor", "mcp.json");
  writeFileSync(file, "{ not json");
  assert.match(run(base()).log, /is not valid JSON; left untouched/);
  assert.equal(readFileSync(file, "utf8"), "{ not json");
  writeFileSync(file, JSON.stringify({ mcpServers: { mine: { command: "x" } } }));
  run(base());
  assert.equal(existsSync(`${file}.bak`), true);
  assert.ok(JSON.parse(readFileSync(file, "utf8")).mcpServers.mine);
});

test("repo scope writes the claude agent and .mcp.json inside the repo", () => {
  run(base({ targets: ["claude"], scope: "repo", repos: [repo] }));
  assert.equal(existsSync(join(repo, ".claude", "agents", "sdlc-orchestrator.md")), true);
  assert.equal(existsSync(join(repo, ".mcp.json")), true);
});

test("a bad tier group is refused before anything in the config changes", () => {
  const before = readFileSync(process.env.SDLC_CONFIG!, "utf8");
  assert.throws(() => run(base({ platform: "claude", tiers: [{ tier: "small", spec: "claude:a-model" }, { tier: "large", spec: "nope:x" }] })), (e: any) => e instanceof InstallError && /--large: .*unknown platform/.test(e.message));
  assert.equal(readFileSync(process.env.SDLC_CONFIG!, "utf8"), before);
});

test("an unknown default platform is refused before any group or repo is written", () => {
  const before = readFileSync(process.env.SDLC_CONFIG!, "utf8");
  assert.throws(() => run(base({ repos: [repo], platform: "nope", tiers: [{ tier: "medium", spec: "claude:a-model" }] })), (e: any) => e instanceof InstallError && /--platform: unknown platform 'nope'/.test(e.message));
  assert.equal(readFileSync(process.env.SDLC_CONFIG!, "utf8"), before);
});

test("tiers, repos with a test command and the default platform are written through the config rules", () => {
  run(base({ repos: [repo], testCommand: "npm test", platform: "cursor", tiers: [{ tier: "small", spec: "claude:a-model,cursor:b-model" }] }));
  const cfg = config();
  assert.equal(cfg.default_platform, "cursor");
  assert.deepEqual(cfg.model_groups.small, [{ platform: "claude", model: "a-model" }, { platform: "cursor", model: "b-model" }]);
  assert.equal(Object.values<any>(cfg.projects)[0].test_command, "npm test");
});

test("a missing repo and an unbuilt package are refused", () => {
  assert.throws(() => run(base({ repos: [join(home, "missing")] })), /repo path does not exist/);
  assert.throws(() => run(base({ packageRoot: mkdtempSync(join(tmpdir(), "sdlc-unbuilt-")) })), (e: any) => e instanceof Error);
});

test("a claude install writes the /sdlc-orchestrator command that hands the request to the agent", () => {
  const dir = mkdtempSync(join(tmpdir(), "sdlc-install-cmd-"));
  process.env.USERPROFILE = dir;
  process.env.HOME = dir;
  run(base({ targets: ["claude"] }));
  process.env.USERPROFILE = home;
  process.env.HOME = home;
  const command = readFileSync(join(dir, ".claude", "commands", "sdlc-orchestrator.md"), "utf8");
  assert.match(command, /^---\ndescription: .+\nargument-hint: /);
  assert.match(command, /sdlc-orchestrator agent/);
  assert.match(command, /\$ARGUMENTS/);
  assert.match(readFileSync(join(dir, ".claude", "agents", "sdlc-orchestrator.md"), "utf8"), /Use proactively/);
});

test("a claude repo install puts the command in the repo's .claude folder", () => {
  run(base({ targets: ["claude"], scope: "repo", repos: [repo] }));
  assert.equal(existsSync(join(repo, ".claude", "commands", "sdlc-orchestrator.md")), true);
});

test("a dry run writes no command file", () => {
  const dry = mkdtempSync(join(tmpdir(), "sdlc-install-cmd-dry-"));
  process.env.USERPROFILE = dry;
  process.env.HOME = dry;
  run(base({ targets: ["claude"], dryRun: true }));
  process.env.USERPROFILE = home;
  process.env.HOME = home;
  assert.equal(existsSync(join(dry, ".claude", "commands")), false);
});
