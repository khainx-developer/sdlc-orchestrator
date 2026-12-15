import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

const dir = mkdtempSync(join(tmpdir(), "sdlc-vt-"));
const data = join(dir, "data");
mkdirSync(data);
process.env.SDLC_DATA_DIR = data;
const cfgPath = join(dir, "config.json");
process.env.SDLC_CONFIG = cfgPath;
delete process.env.SDLC_AUTOPILOT;
delete process.env.SDLC_VERIFY_DISPATCH_ID;
delete process.env.SDLC_VERIFY_KEY;

const worker = join(dir, "worker.mjs");
writeFileSync(worker, `console.log("no document");\n`);

const app: Server = createServer((_q, r) => r.end("ok"));
await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;

const repo = join(dir, "my-api");
mkdirSync(repo);
writeFileSync(cfgPath, JSON.stringify({
  default_platform: "w", require_model: false,
  platforms: { w: { command: process.execPath, args: [worker, "{prompt_file}"], prompt_via: "file", mcp_client: true } },
  projects: { [repo]: { verify_url: url, verify_start_command: "SECRET=sk-ant-api03-abcdefghijklmnopqrstuvwxyz node app.js" } },
}));
const git = (...a: string[]) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...a], { cwd: repo, encoding: "utf8" }).trim();
git("init", "-q", "-b", "main");
writeFileSync(join(repo, "a.txt"), "a");
git("add", "-A");
git("commit", "-q", "-m", "init");
git("branch", "story/vt");

const { Workflow } = await import("../plugins/sdlc/workflow/service.js");
(await import("./auto-assess.js")).autoAssessAll(Workflow);
const { registerSessionTools } = await import("../mcp/dispatch/session-tools.js");
const { registerConfigTools } = await import("../mcp/dispatch/config-tools.js");
const { registerKnowledgeTools } = await import("../mcp/dispatch/knowledge-tools.js");
const { verifyWorkerEnv, registerVerifyWorkerTools, pollHandover } = await import("../mcp/dispatch/verify-worker-tools.js");
const { requestHandover, awaitHandover, signalHandoverDone } = await import("../plugins/sdlc/dispatch/verify-session.js");
const { getDispatch, cancelDispatch } = await import("../plugins/sdlc/dispatch/runner.js");
const { isRunning, readDispatchMeta, dispatchDir, metaFile } = await import("../plugins/sdlc/stores/dispatch-store.js");
const { updateVerifyState, readVerifyState } = await import("../plugins/sdlc/stores/verify-state.js");
const { buildInvocation, runTurn } = await import("../plugins/sdlc/autopilot/agent.js");

type Handler = (a: any) => Promise<{ content: { text: string }[]; isError?: boolean }>;
function stub() {
  const tools = new Map<string, Handler>();
  const server = { tool: (name: string, _d: string, _s: unknown, h: Handler) => { tools.set(name, h); } } as unknown as McpServer;
  return { server, tools };
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const live: ChildProcess[] = [];
after(() => { for (const c of live) c.kill(); app.close(); });

const light = { files_affected: 1, reversible: true, breaking: false, has_precedent: true, requirement_clarity: "high" as const };
const REQ = "# Requirement: x\n\n## Acceptance Criteria\n1. first thing works\n2. second thing works\n\n## Open Questions\nNone.\n";
const wf = new Workflow();
const task = wf.createTask({ project_root: repo, title: "v", source: "adhoc", flags: light });
wf.recordArtifact(task.task_id, "requirement", REQ);
const bare = wf.createTask({ project_root: repo, title: "bare", source: "adhoc", flags: light });

test("AC9 registration: the chat server has dispatch_verify_task and no worker, done, pause or resume tool", () => {
  const { server, tools } = stub();
  registerConfigTools(server);
  registerSessionTools(server);
  registerKnowledgeTools(server);
  const names = [...tools.keys()];
  assert.ok(names.includes("dispatch_verify_task"));
  for (const n of names) assert.doesNotMatch(n, /verify_request_handover|verify_checkpoint|done|pause|resume/);
});

test("AC9 worker env: null for an empty or half-set env, worker tools only with both", () => {
  assert.equal(verifyWorkerEnv({}), null);
  assert.equal(verifyWorkerEnv({ SDLC_VERIFY_DISPATCH_ID: "d_aaaaaaaa" }), null);
  assert.equal(verifyWorkerEnv({ SDLC_VERIFY_KEY: "k" }), null);
  assert.deepEqual(verifyWorkerEnv({ SDLC_VERIFY_DISPATCH_ID: "d_aaaaaaaa", SDLC_VERIFY_KEY: "k" }), { id: "d_aaaaaaaa", key: "k" });
  const { server, tools } = stub();
  assert.throws(() => registerVerifyWorkerTools(server), /SDLC_VERIFY_DISPATCH_ID/);
  process.env.SDLC_VERIFY_DISPATCH_ID = "d_aaaaaaaa";
  process.env.SDLC_VERIFY_KEY = "k";
  try {
    registerVerifyWorkerTools(server);
    assert.deepEqual([...tools.keys()].sort(), ["verify_checkpoint", "verify_request_handover"]);
  } finally {
    delete process.env.SDLC_VERIFY_DISPATCH_ID;
    delete process.env.SDLC_VERIFY_KEY;
  }
});

test("AC1 and AC17 wrappers: dispatch_verify_task returns an id, get_repo_settings has a redacted verify block", async () => {
  const { server, tools } = stub();
  registerSessionTools(server);
  const started = await tools.get("dispatch_verify_task")!({ task_id: task.task_id, project_root: repo, branch: "story/vt", platform: "w" });
  assert.equal(started.isError, undefined, started.content[0].text);
  const out = JSON.parse(started.content[0].text);
  assert.match(out.dispatch_id, /^d_[0-9a-f]{8}$/);
  assert.equal(getDispatch(out.dispatch_id).kind, "verify");
  const end = Date.now() + 30_000;
  while (Date.now() < end && isRunning(getDispatch(out.dispatch_id).status)) await sleep(50);
  assert.equal(getDispatch(out.dispatch_id).status, "failed");

  const bad = await tools.get("dispatch_verify_task")!({ task_id: bare.task_id, project_root: repo, branch: "story/vt", platform: "w" });
  assert.equal(bad.isError, true);
  assert.match(bad.content[0].text, /no requirement with acceptance criteria/);

  const settings = JSON.parse((await tools.get("get_repo_settings")!({ project_root: repo })).content[0].text);
  assert.equal(settings.verify.url, url);
  assert.equal(settings.verify.ready, true);
  assert.equal(settings.verify.headed, true);
  assert.doesNotMatch(settings.verify.start_command, /sk-ant/);
});

function liveVerifyMeta(id: string) {
  mkdirSync(dispatchDir(id), { recursive: true });
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", windowsHide: true });
  live.push(child);
  writeFileSync(metaFile(id), JSON.stringify({ dispatch_id: id, kind: "verify", task_id: "T-wait", platform: "w", project_root: repo, status: "in-flight", started_at: new Date().toISOString(), pid: child.pid }));
}

test("status text: a waiting session returns waiting_reason, waiting_since and the verify done command", async () => {
  const id = "d_b0000001";
  liveVerifyMeta(id);
  updateVerifyState(id, (s) => { s.handovers.push({ n: 1, reason: "log in with MFA", requested_at: new Date().toISOString(), outcome: "open" }); });
  const { server, tools } = stub();
  registerSessionTools(server);
  const r = JSON.parse((await tools.get("get_dispatch_result")!({ dispatch_id: id, wait_seconds: 0 })).content[0].text);
  assert.equal(r.status, "waiting_for_developer");
  assert.equal(r.waiting_reason, "log in with MFA");
  assert.ok(r.waiting_since);
  assert.match(r.next, new RegExp(`sdlc-orchestrator verify done ${id}`));
  assert.equal(readDispatchMeta(id).status, "in-flight");
  cancelDispatch(id);
});

test("worker long poll: a short wait reports still_waiting, then done after the developer signals", async () => {
  const id = "d_b0000002";
  liveVerifyMeta(id);
  const key = "k".repeat(16);
  const { createHash } = await import("node:crypto");
  updateVerifyState(id, (s) => { s.key_sha256 = createHash("sha256").update(key).digest("hex"); });
  const { handover } = requestHandover(id, key, "log in with MFA");
  assert.equal((await awaitHandover(id, key, handover, 100)).state, "still_waiting");
  assert.equal(requestHandover(id, key, "log in with MFA").handover, handover);
  signalHandoverDone(id, "developer", "ok");
  assert.deepEqual(await awaitHandover(id, key, handover, 100), { state: "done", note: "ok" });
  cancelDispatch(id);
});

test("F2 a re-poll with the handover number keeps waiting on the same handover after the developer is done", async () => {
  const id = "d_b0000003";
  liveVerifyMeta(id);
  const key = "k".repeat(16);
  const { createHash } = await import("node:crypto");
  const { mkdtempSync: mk } = await import("node:fs");
  updateVerifyState(id, (s) => { s.key_sha256 = createHash("sha256").update(key).digest("hex"); });
  const session = { id, key };
  const first = await pollHandover(session, { reason: "log in with MFA" }, 100) as any;
  assert.equal(first.still_waiting, true);
  assert.equal(first.handover, 1);
  signalHandoverDone(id, "developer", "ok");
  const again = await pollHandover(session, { reason: "log in with MFA", handover: first.handover }, 100) as any;
  assert.equal(again.state, "done");
  assert.equal(again.handover, 1);
  const again2 = await pollHandover(session, { reason: "log in with MFA", handover: 1 }, 100) as any;
  assert.equal(again2.state, "done");
  const s = readVerifyState(id)!;
  assert.equal(s.handovers.length, 1);
  assert.equal(readDispatchMeta(id).status, "in-flight");
  const { checkVerification } = await import("../plugins/sdlc/stores/verification-doc.js");
  const ev = mk(join(tmpdir(), "sdlc-vt-ev-"));
  const png = join(ev, "a.png");
  writeFileSync(png, "x");
  const doc = `# Verification: x

## Summary

## Criteria
- **AC1** — met — ok — evidence: \`${png}\`

## Manual steps

## Defects found
- none
`;
  const check = checkVerification(doc, ["AC1: a"], ev, s.handovers);
  assert.ok(check.ok, check.problems?.join("; "));
  assert.equal((check.rebuilt!.match(/H1 — log in with MFA/g) ?? []).length, 1);
  cancelDispatch(id);
});

test("AC15 autopilot env: runTurn gives the child SDLC_AUTOPILOT=1", async () => {
  const r = await runTurn({ command: process.execPath, args: ["-e", "console.log(process.env.SDLC_AUTOPILOT)"] }, { cwd: dir, timeoutMs: 20_000 });
  assert.equal(r.output, "1");
  assert.equal(typeof buildInvocation, "function");
});

test("AC22 docs mention the verify tools, statuses, keys and CLI command", async () => {
  const { readFileSync } = await import("node:fs");
  const docs = (name: string) => readFileSync(join(process.cwd(), "docs", name), "utf8");
  const tools = docs("mcp-servers.md");
  for (const word of ["dispatch_verify_task", "verify_request_handover", "verify_checkpoint", "waiting_for_developer"]) assert.ok(tools.includes(word), `mcp-servers.md should mention ${word}`);
  const config = docs("configuration.md");
  for (const key of ["verify_url", "verify_start_command", "verify_headed", "verify_handover_timeout"]) assert.ok(config.includes(key), `configuration.md should mention ${key}`);
  assert.ok(docs("cli.md").includes("verify done"));
});
