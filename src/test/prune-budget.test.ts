import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

function freshHome(): string {
  const home = mkdtempSync(join(tmpdir(), "sdlc-prune-budget-"));
  process.env.SDLC_DATA_DIR = home;
  process.env.SDLC_CONFIG = join(home, "config.json");
  return home;
}

freshHome();
const { Workflow } = await import("../plugins/sdlc/workflow/service.js");
(await import("./auto-assess.js")).autoAssessAll(Workflow);
const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");

type Wf = InstanceType<typeof Workflow>;
const ROOT = "/repo-prune";
const DAY = 24 * 60;
const light = { files_affected: 1, reversible: true, breaking: false, has_precedent: true, requirement_clarity: "high" as const };
const cli = fileURLToPath(new URL("../cli/index.js", import.meta.url));
const dispatchServer = fileURLToPath(new URL("../mcp/dispatch/server.js", import.meta.url));
const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();
const dispatchesDir = () => join(process.env.SDLC_DATA_DIR!, "dispatches");
const recordExists = (id: string) => existsSync(join(dispatchesDir(), id));

const addTask = (wf: Wf, title = "a", project_root = ROOT) =>
  wf.createTask({ project_root, title, source: "adhoc", flags: light }).task_id;

function startRunAt(wf: Wf, started_at: string, max_dispatches: number): string {
  const { run_id } = wf.autonomy.startRun({ project_root: ROOT, max_dispatches }).run;
  wf.db.prepare("UPDATE autonomy_runs SET started_at=? WHERE run_id=?").run(started_at, run_id);
  return run_id;
}

function finishedRecord(dispatch_id: string, task_id: string, started_at: string, finished_at: string): string {
  const dir = join(dispatchesDir(), dispatch_id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "meta.json"), JSON.stringify({ dispatch_id, kind: "coding", task_id, platform: "x", project_root: "/r", status: "completed", started_at, finished_at }));
  return dispatch_id;
}

const dispatches = (...args: string[]) => spawnSync(process.execPath, [cli, "dispatches", ...args], { encoding: "utf8", env: process.env });

function pruneAll() {
  const r = dispatches("prune", "--days", "0", "--yes");
  assert.equal(r.status, 0, r.stderr);
}

async function startDispatchServer() {
  const client = new Client({ name: "test", version: "0" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [dispatchServer], env: process.env as Record<string, string>, stderr: "ignore" }));
  await client.close();
}

const sessions = (wf: Wf, run_id: string) => {
  const { used, max, exhausted } = wf.autonomy.budget(wf.autonomy.getRun(run_id));
  return { used, max, exhausted };
};
const SPENT = { used: 1, max: 1, exhausted: true };
const UNUSED = { used: 0, max: 1, exhausted: false };

function exhaustedRun() {
  const wf = new Workflow();
  const task_id = addTask(wf);
  const run_id = startRunAt(wf, minutesAgo(60), 1);
  const dispatch_id = finishedRecord("d_a0000001", task_id, minutesAgo(50), minutesAgo(40));
  assert.deepEqual(sessions(wf, run_id), SPENT, "before the prune");
  return { wf, task_id, run_id, dispatch_id };
}

test("a live run with no sessions left stays exhausted after dispatches prune", () => {
  freshHome();
  const { wf, run_id } = exhaustedRun();
  pruneAll();
  assert.deepEqual(sessions(wf, run_id), SPENT);
  assert.equal(wf.autonomy.getRun(run_id).status, "active");
  pruneAll();
  assert.deepEqual(sessions(wf, run_id), SPENT, "after a second prune");
});

test("a live run longer than the retention stays exhausted after the dispatch server starts", async () => {
  freshHome();
  const wf = new Workflow();
  const task_id = addTask(wf);
  const run_id = startRunAt(wf, minutesAgo(21 * DAY), 1);
  finishedRecord("d_a0000001", task_id, minutesAgo(20 * DAY), minutesAgo(20 * DAY - 10));
  const uncharged = finishedRecord("d_b0000001", "no-such-task", minutesAgo(20 * DAY), minutesAgo(20 * DAY - 10));
  assert.deepEqual(sessions(wf, run_id), SPENT, "before the server starts");
  await startDispatchServer();
  assert.equal(recordExists(uncharged), false, "the startup prune ran");
  assert.deepEqual(sessions(wf, run_id), SPENT);
  assert.equal(wf.autonomy.getRun(run_id).status, "active");
});

test("a prune removes the records no run is charged for, adds none of them to the budget, and later sessions still count", () => {
  freshHome();
  const wf = new Workflow();
  const enrolled = addTask(wf);
  const run_id = startRunAt(wf, minutesAgo(60), 3);
  const outside = addTask(wf, "outside", "/repo-outside");
  finishedRecord("d_a0000001", enrolled, minutesAgo(50), minutesAgo(40));
  const beforeRun = finishedRecord("d_b0000001", enrolled, minutesAgo(90), minutesAgo(80));
  const noRun = finishedRecord("d_b0000002", outside, minutesAgo(50), minutesAgo(40));
  pruneAll();
  assert.deepEqual([recordExists(beforeRun), recordExists(noRun)], [false, false]);
  assert.deepEqual(sessions(wf, run_id), { used: 1, max: 3, exhausted: false });
  finishedRecord("d_a0000002", enrolled, minutesAgo(30), minutesAgo(20));
  assert.deepEqual(sessions(wf, run_id), { used: 2, max: 3, exhausted: false }, "a session after the prune");
  pruneAll();
  assert.deepEqual(sessions(wf, run_id), { used: 2, max: 3, exhausted: false }, "pruned again");
});

test("moving a task to another run after a prune leaves its used session with the first run only", () => {
  freshHome();
  const { wf, task_id, run_id: first } = exhaustedRun();
  pruneAll();
  const second = startRunAt(wf, minutesAgo(30), 1);
  assert.equal(wf.getTask(task_id).run_id, second);
  assert.deepEqual(sessions(wf, first), SPENT);
  assert.deepEqual(sessions(wf, second), UNUSED);
  wf.autonomy.enroll(task_id, first);
  assert.deepEqual(sessions(wf, first), SPENT, "after the task moved back");
  assert.deepEqual(sessions(wf, second), UNUSED, "after the task moved back");
});

test("deleting a task after a prune keeps its used session, counted once", () => {
  freshHome();
  const { wf, task_id, run_id } = exhaustedRun();
  pruneAll();
  wf.deleteTask(task_id);
  assert.deepEqual(sessions(wf, run_id), SPENT);
  pruneAll();
  assert.deepEqual(sessions(wf, run_id), SPENT, "pruned after the delete");
});

test("a prune after a move and a delete counts every session once, in the run that used it", () => {
  freshHome();
  const wf = new Workflow();
  const moved = addTask(wf, "moved");
  const first = startRunAt(wf, minutesAgo(60), 5);
  finishedRecord("d_a0000001", moved, minutesAgo(55), minutesAgo(50));
  const deleted = addTask(wf, "deleted");
  const second = startRunAt(wf, minutesAgo(40), 5);
  finishedRecord("d_a0000002", moved, minutesAgo(30), minutesAgo(25));
  finishedRecord("d_a0000003", deleted, minutesAgo(30), minutesAgo(25));
  wf.deleteTask(deleted);
  const used = () => [sessions(wf, first).used, sessions(wf, second).used];
  assert.deepEqual(used(), [1, 2], "before the prune");
  pruneAll();
  assert.deepEqual(used(), [1, 2], "after the prune");
  wf.deleteTask(moved);
  assert.deepEqual(used(), [1, 2], "after the moved task is deleted too");
});

test("a dry run changes no record, no stored run and no budget; the real prune then keeps the budget", () => {
  freshHome();
  const { wf, run_id, dispatch_id } = exhaustedRun();
  const uncharged = finishedRecord("d_b0000001", "no-such-task", minutesAgo(50), minutesAgo(40));
  const stored = () => ({
    records: readdirSync(dispatchesDir()).sort().map((id) => [id, readFileSync(join(dispatchesDir(), id, "meta.json"), "utf8")]),
    rows: ["tasks", "autonomy_runs", "autonomy_run_dispatches", "autonomy_log"].map((table) => wf.db.prepare(`SELECT * FROM ${table}`).all()),
  });
  const before = stored();
  const dry = dispatches("prune", "--days", "0");
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /would remove/);
  assert.deepEqual(stored(), before);
  assert.deepEqual([recordExists(dispatch_id), recordExists(uncharged)], [true, true]);
  assert.deepEqual(sessions(wf, run_id), SPENT, "after the dry run");
  pruneAll();
  assert.equal(recordExists(uncharged), false);
  assert.deepEqual(sessions(wf, run_id), SPENT, "after the real prune");
});

test("a prune keeps the budget of a run in a database from before run sessions were stored", () => {
  freshHome();
  const { wf, run_id } = exhaustedRun();
  wf.db.exec("DROP TABLE autonomy_run_dispatches");
  wf.db.close();
  pruneAll();
  assert.deepEqual(sessions(new Workflow(), run_id), SPENT);
});

test("a prune that cannot store the used sessions does not give them back", () => {
  freshHome();
  const { wf, run_id } = exhaustedRun();
  wf.db.exec("CREATE TRIGGER refuse_store BEFORE INSERT ON autonomy_run_dispatches BEGIN SELECT RAISE(ABORT, 'forced failure'); END");
  dispatches("prune", "--days", "0", "--yes");
  assert.deepEqual(sessions(wf, run_id), SPENT);
  wf.db.exec("DROP TRIGGER refuse_store");
  pruneAll();
  assert.deepEqual(sessions(wf, run_id), SPENT, "after a prune that worked");
});

test("a prune works before a workflow database exists without creating one, and keeps the budget once there is one", () => {
  const home = freshHome();
  const orphan = finishedRecord("d_b0000001", "no-such-task", minutesAgo(50), minutesAgo(40));
  pruneAll();
  assert.equal(recordExists(orphan), false);
  assert.equal(existsSync(join(home, "workflow.db")), false);
  const { wf, run_id } = exhaustedRun();
  pruneAll();
  assert.deepEqual(sessions(wf, run_id), SPENT);
});

test("a writable workflow connection waits up to 3 seconds for another process's lock, as a read-only one does", () => {
  freshHome();
  const wf = new Workflow();
  const timeout = wf.db.prepare("PRAGMA busy_timeout").get() as { timeout: number };
  assert.equal(timeout.timeout, 3000);
});
