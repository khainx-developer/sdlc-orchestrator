import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import type { ExecutionRequest } from "../ai-factory-core/client.js";

const dir = mkdtempSync(join(tmpdir(), "sdlc-generic-"));
process.env.SDLC_DATA_DIR = dir;
const fake = join(dir, "fake-ai.mjs");
writeFileSync(fake, `
import { writeFileSync, appendFileSync, mkdirSync } from "node:fs";
const action = process.env.FAKE_ACTION || "";
if (action === "write") writeFileSync("changed.txt", "x");
if (action === "edit-frozen") appendFileSync("tests/a.test.js", "cheat");
console.log("done");
`);
const cfgPath = join(dir, "config.json");
writeFileSync(cfgPath, JSON.stringify({
  default_platform: "fake", require_model: false,
  platforms: { fake: { command: process.execPath, args: [fake], prompt_via: "stdin", model: "fake-model" } },
}));
process.env.SDLC_CONFIG = cfgPath;

const { factoryClient } = await import("../plugins/sdlc/dispatch/factory-client.js");
const { getDispatch } = await import("../plugins/sdlc/dispatch/runner.js");

let n = 0;
function folder(git: boolean): string {
  const root = join(dir, `ws-${++n}`);
  mkdirSync(join(root, "tests"), { recursive: true });
  writeFileSync(join(root, "tests", "a.test.js"), "t1");
  if (git) {
    const g = (...a: string[]) => execFileSync("git", a, { cwd: root });
    g("init", "-q"); g("add", "-A"); g("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "init");
  }
  return root;
}

async function sdlc(kind: "analysis" | "coding", action: string, extra: Record<string, unknown> = {}) {
  process.env.FAKE_ACTION = action;
  try {
    const root = folder(true);
    const m = await factoryClient.submitSession({ kind, task_id: `T-${++n}`, platformId: "fake", req: { projectRoot: root, extraReadRoots: [], prompt: "p" }, ...extra });
    await factoryClient.get(m.dispatch_id, 20);
    return getDispatch(m.dispatch_id);
  } finally { delete process.env.FAKE_ACTION; }
}

async function generic(action: string, git: boolean, extra: Partial<ExecutionRequest> = {}) {
  process.env.FAKE_ACTION = action;
  try {
    const root = folder(git);
    const rec = await factoryClient.submit({ idempotencyKey: `g-${++n}`, pluginId: "demo", prompt: "p", workspace: { root }, permission: "read-only", ...extra });
    await factoryClient.get(rec.id, 20);
    return { root, meta: getDispatch(rec.id), key: `g-${n}` };
  } finally { delete process.env.FAKE_ACTION; }
}

test("SDLC dispatches keep their statuses for every guard", async () => {
  const rows = [
    { name: "analysis clean", got: await sdlc("analysis", ""), status: "completed", field: undefined },
    { name: "analysis writes a file", got: await sdlc("analysis", "write"), status: "failed", field: "read_only_violation" },
    { name: "coding clean", got: await sdlc("coding", ""), status: "completed", field: undefined },
    { name: "coding writes a file", got: await sdlc("coding", "write"), status: "completed", field: undefined },
    { name: "coding outside scope, scope_check fail", got: await sdlc("coding", "write", { scopeCheck: "fail", targetFiles: ["allowed/"] }), status: "failed", field: "scope_check" },
    { name: "coding edits a frozen file", got: await sdlc("coding", "edit-frozen", { frozenFiles: ["tests/a.test.js"] }), status: "failed", field: "frozen_test_violation" },
  ];
  for (const r of rows) {
    assert.equal(r.got.status, r.status, r.name);
    if (r.field) assert.ok((r.got as any)[r.field], `${r.name}: ${r.field}`);
  }
  assert.equal(rows[3].got.files_touched?.[0], "changed.txt");
});

test("a request that sets kind in its metadata gets the checks of that kind, as before", async () => {
  const analysis = await generic("write", true, { metadata: { kind: "analysis", task_id: "T-m1" } });
  assert.equal(analysis.meta.status, "failed");
  assert.deepEqual(analysis.meta.read_only_violation, ["changed.txt"]);
  assert.equal(analysis.meta.kind, "analysis");
  assert.equal(analysis.meta.task_id, "T-m1");
  const coding = await generic("write", true, { permission: "read-write", metadata: { kind: "coding", task_id: "T-m2" } });
  assert.equal(coding.meta.status, "completed");
  assert.deepEqual(coding.meta.files_touched, ["changed.txt"]);
  assert.equal(coding.meta.kind, "coding");
});

test("a read-only request without a kind runs without the analysis checks", async () => {
  const r = await generic("write", true);
  assert.equal(r.meta.status, "completed");
  assert.equal(r.meta.read_only_violation, undefined);
  assert.equal(r.meta.artifact, undefined);
  assert.equal(r.meta.kind, "generic");
});

test("a request without a kind runs in a folder that is not a git repo", async () => {
  const ro = await generic("", false);
  assert.equal(ro.meta.status, "completed");
  const rw = await generic("write", false, { permission: "read-write" });
  assert.equal(rw.meta.status, "completed");
  assert.equal(existsSync(join(rw.root, "changed.txt")), true);
});

test("a read-write request without a kind gets no coding checks", async () => {
  const r = await generic("write", true, { permission: "read-write", metadata: { scope: "x" } });
  assert.equal(r.meta.status, "completed");
  assert.equal(r.meta.files_changed, undefined);
  assert.equal(r.meta.files_touched, undefined);
  assert.equal(r.meta.success, undefined);
  assert.equal(r.meta.scope_check, undefined);
});

test("a request without task_id does not borrow the idempotency key as a task", async () => {
  const r = await generic("", true);
  assert.equal(r.meta.task_id, "");
  assert.equal((await factoryClient.usage({ match: { task_id: r.key } })).total.dispatches, 0);
  assert.equal((await factoryClient.usage({ match: { plugin_id: "demo" } })).total.dispatches >= 1, true);
});

test("an unknown kind in the metadata is refused", async () => {
  await assert.rejects(factoryClient.submit({ idempotencyKey: "bad-kind", pluginId: "demo", prompt: "p", workspace: { root: folder(true) }, permission: "read-only", metadata: { kind: "mystery" } }), /unknown kind/);
});
