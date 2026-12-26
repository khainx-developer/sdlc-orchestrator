import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const data = mkdtempSync(join(tmpdir(), "sdlc-mcp-"));
process.env.SDLC_DATA_DIR = data;
process.env.SDLC_CONFIG = join(data, "config.json");
const project = join(data, "my-api");
mkdirSync(project);
writeFileSync(process.env.SDLC_CONFIG, JSON.stringify({ default_platform: "claude", platforms: {} }));

const { addProject } = await import("../config/config-projects.js");
const { addMcpServer, removeMcpServer, listMcpServers, mcpSpecs, mcpNotes } = await import("../config/project-mcp.js");
const { describeConfig } = await import("../config/config-describe.js");
const { PLATFORMS } = await import("../ai-runtime-adapter/platforms/platforms.js");
const { sessionContext } = await import("../plugins/sdlc/dispatch/context.js");

addProject(project);
const key = "k".repeat(30);
const server = { transport: "http" as const, url: "http://localhost:5088/mcp", headers: { Authorization: `Bearer ${key}` }, sessions: ["analysis" as const, "coding" as const], use: "search the code before reading files" };

const request = (permission: "read-only" | "read-write") => ({
  permission, prompt: "p", promptFile: join(data, "d", "prompt.md"), projectRoot: project, extraReadRoots: [],
  projectMcp: mcpSpecs(project, "analysis"),
});

test("a server is added by project name and reaches only its sessions", () => {
  assert.equal(addMcpServer("my-api", "code-search", server).name, "code-search");
  assert.deepEqual(Object.keys(mcpSpecs(project, "coding")), ["code-search"]);
  assert.deepEqual(mcpSpecs(project, "review"), {});
  assert.match(mcpNotes(project, "analysis")!, /search the code before reading files/);
  assert.match(sessionContext({ projectRoot: project, platformId: "claude", session: "coding" }).mcp!, /code-search/);
  assert.equal(sessionContext({ projectRoot: project, platformId: "codex", session: "coding" }).mcp, null);
});

test("the header value is never shown", () => {
  for (const shown of [JSON.stringify(describeConfig()), JSON.stringify(listMcpServers("my-api"))]) {
    assert.ok(!shown.includes(key));
    assert.match(shown, /Bearer \*\*\*/);
  }
});

test("reserved names, duplicates, unknown projects and bad input are refused", () => {
  assert.throws(() => addMcpServer("my-api", "dispatch", server), /used by this tool/);
  assert.throws(() => addMcpServer("my-api", "code-search", server), /already exists/);
  assert.throws(() => addMcpServer("other", "a", server), /not a registered project/);
  assert.throws(() => addMcpServer("my-api", "a", { transport: "http", url: "localhost" }), /URL/);
  assert.throws(() => addMcpServer("my-api", "a", { transport: "stdio" }), /command/);
});

test("Claude Code and Copilot get the server in a secret session file and may call it", () => {
  const claude = PLATFORMS.claude.build(request("read-only"), {}, "p");
  assert.match(claude.args[claude.args.indexOf("--allowedTools") + 1], /mcp__code-search/);
  const file = claude.files!.find((f) => f.path.endsWith("mcp.claude.json"))!;
  assert.equal(file.secret, true);
  assert.equal(JSON.parse(file.content).mcpServers["code-search"].headers.Authorization, `Bearer ${key}`);
  assert.ok(claude.args.includes("--mcp-config"));
  assert.ok(!claude.args.join(" ").includes(key));
  const copilot = PLATFORMS.copilot.build(request("read-only"), {}, "p");
  assert.ok(copilot.args.includes("--additional-mcp-config"));
  assert.ok(copilot.args.includes("code-search"));
});

test("a tool list limits what a session may call, and variables are read at dispatch", () => {
  addMcpServer("my-api", "docs", { transport: "http", url: "https://example.test/mcp", headers: { Authorization: "Bearer ${MY_MCP_KEY}" }, tools: ["search"], sessions: ["e2e"] });
  delete process.env.MY_MCP_KEY;
  assert.throws(() => mcpSpecs(project, "e2e"), /MY_MCP_KEY/);
  process.env.MY_MCP_KEY = "abc";
  const inv = PLATFORMS.claude.build({ ...request("read-write"), projectMcp: mcpSpecs(project, "e2e") }, {}, "p");
  assert.match(inv.args[inv.args.indexOf("--allowedTools") + 1], /Write,mcp__docs__search$/);
  assert.equal(removeMcpServer("my-api", "docs").removed, true);
});

test("the mcp command adds, lists without secrets and removes", () => {
  const cli = join(dirname(fileURLToPath(import.meta.url)), "..", "cli", "index.js");
  const run = (...args: string[]) => spawnSync(process.execPath, [cli, "mcp", ...args], { encoding: "utf8", env: process.env });
  const added = run("add", "--transport", "http", "extra", "http://localhost:1/mcp", "--header", `Authorization: Bearer ${key}`, "--project", "my-api");
  assert.equal(added.status, 0, added.stderr);
  const stdio = run("add", "local", "--project", resolve(project), "--env", "A=b", "--", "node", "server.mjs", "--port", "1");
  assert.equal(stdio.status, 0, stdio.stderr);
  const listed = run("list", "--project", "my-api").stdout;
  assert.ok(listed.includes("extra") && listed.includes("server.mjs") && !listed.includes(key));
  assert.match(run("remove", "extra", "--project", "my-api").stdout, /removed/);
  assert.ok(existsSync(process.env.SDLC_CONFIG!) && !readFileSync(process.env.SDLC_CONFIG!, "utf8").includes("localhost:1/"));
});
