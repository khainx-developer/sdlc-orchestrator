import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.SDLC_DATA_DIR = mkdtempSync(join(tmpdir(), "sdlc-args-"));
const { McpServer } = await import("@modelcontextprotocol/sdk/server/mcp.js");
const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
const { registerSessionTools } = await import("../mcp/dispatch/session-tools.js");

async function connect() {
  const server = new McpServer({ name: "dispatch-test", version: "0" });
  registerSessionTools(server);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "t", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

test("dispatch_coding_task does not need `stage`: leaving it out is no longer an input-validation error", async () => {
  const client = await connect();
  const notRepo = mkdtempSync(join(tmpdir(), "not-a-repo-"));
  const res: any = await client.callTool({ name: "dispatch_coding_task", arguments: { task_id: "t1", project_root: notRepo, branch: "story/x", instructions: "do it" } });
  const text = JSON.stringify(res.content);
  assert.doesNotMatch(text, /Input validation error|expected string, received undefined/, "the arguments were accepted; the handler itself refuses the folder");
  assert.equal(res.isError, true, "the handler refuses a folder that is not a git repo");
});

test("a missing required argument is still refused by the schema", async () => {
  const client = await connect();
  const res: any = await client.callTool({ name: "dispatch_coding_task", arguments: { task_id: "t1", project_root: "x", branch: "story/x" } }).catch((e) => ({ isError: true, content: [{ text: String(e.message) }] }));
  assert.equal(res.isError, true);
  assert.match(JSON.stringify(res.content), /instructions/);
});
