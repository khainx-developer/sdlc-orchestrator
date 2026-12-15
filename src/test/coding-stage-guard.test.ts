import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

process.env.SDLC_DATA_DIR = mkdtempSync(join(tmpdir(), "sdlc-stage-guard-"));
const { Workflow } = await import("../plugins/sdlc/workflow/service.js");
(await import("./auto-assess.js")).autoAssessAll(Workflow);
const { McpServer } = await import("@modelcontextprotocol/sdk/server/mcp.js");
const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
const { registerSessionTools } = await import("../mcp/dispatch/session-tools.js");

const light = { files_affected: 1, reversible: true, breaking: false, has_precedent: true, requirement_clarity: "high" as const };
const risky = { ...light, breaking: true };

function gitRepo() {
  const dir = mkdtempSync(join(tmpdir(), "stage-guard-repo-"));
  execFileSync("git", ["init", "-q", dir]);
  return dir;
}

async function connect() {
  const server = new McpServer({ name: "dispatch-test", version: "0" });
  registerSessionTools(server);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "t", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

test("a task still in requirement is refused a coding session", () => {
  const wf = new Workflow();
  const t = wf.createTask({ project_root: "/r", title: "x", source: "adhoc", flags: risky });
  assert.equal(t.stage, "requirement");
  assert.throws(() => wf.requireImplementationStage(t.task_id), /before 'implementation'/);
});

test("a task in implementation is allowed a coding session", () => {
  const wf = new Workflow();
  const t = wf.createTask({ project_root: "/r", title: "y", source: "adhoc", flags: light });
  assert.equal(t.stage, "implementation");
  assert.doesNotThrow(() => wf.requireImplementationStage(t.task_id));
});

test("an unknown task is refused", () => {
  const wf = new Workflow();
  assert.throws(() => wf.requireImplementationStage("task_missing"), /unknown task_id/);
});

test("dispatch_coding_task refuses an early-stage task and an unknown task", async () => {
  const wf = new Workflow();
  const repo = gitRepo();
  const early = wf.createTask({ project_root: repo, title: "z", source: "adhoc", flags: risky });
  const client = await connect();
  const args = { project_root: repo, branch: "story/z", instructions: "do it" };
  const refused: any = await client.callTool({ name: "dispatch_coding_task", arguments: { ...args, task_id: early.task_id } });
  assert.equal(refused.isError, true);
  assert.match(JSON.stringify(refused.content), /before 'implementation'/);
  const unknown: any = await client.callTool({ name: "dispatch_coding_task", arguments: { ...args, task_id: "task_missing" } });
  assert.equal(unknown.isError, true);
  assert.match(JSON.stringify(unknown.content), /unknown task_id/);
});
