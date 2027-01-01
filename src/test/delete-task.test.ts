import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.SDLC_DATA_DIR = mkdtempSync(join(tmpdir(), "sdlc-delete-"));
const { Workflow } = await import("../plugins/sdlc/workflow/service.js");
const { TABLES_DELETED_WITH_TASK, TABLES_THAT_BLOCK_DELETION } = await import("../plugins/sdlc/workflow/tasks.js");
const { WorkflowError } = await import("../shared/errors.js");

type Wf = InstanceType<typeof Workflow>;

const ROOT = "/delete-task";
const AT = "2020-01-01T00:00:00.000Z";
const light = { files_affected: 1, reversible: true, breaking: false, has_precedent: true, requirement_clarity: "high" as const };

const ROWS_OF_A_TASK: Record<string, Record<string, string | number>> = {
  transitions: { to_stage: "test", created_at: AT },
  stage_artifacts: { stage: "design", version: 1, file: "unused.md", created_at: AT },
  edge_cases: { description: "d", created_at: AT },
  change_requests: { request: "r", created_at: AT },
  approvals: { stage: "plan", created_at: AT },
  lesson_runs: { created_at: AT },
  review_cycles: { review_dispatch_id: "d1", verdict: "approve", findings: "[]", action: "passed", created_at: AT },
  ci_cycles: { pr_number: 1, state: "passed", failing: "[]", action: "passed", created_at: AT },
  gate_waivers: { gate: "ci", version: 1, reason: "r", created_at: AT },
  pr_feedback_items: { source: "comment", ext_id: "c1", text: "t", status: "open", created_at: AT, updated_at: AT },
  pr_feedback_replies: { text: "t", hash: "h", status: "draft", created_at: AT },
  autonomy_log: { kind: "k", summary: "s", created_at: AT },
  autonomy_run_dispatches: { run_id: "run-x" },
  search_fts: { kind: "artifact", project_root: ROOT, stage: "design", text: "t" },
};

function insert(wf: Wf, table: string, row: Record<string, string | number>) {
  const columns = Object.keys(row);
  const sql = `INSERT INTO ${table} (${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})`;
  return Number(wf.db.prepare(sql).run(...Object.values(row)).lastInsertRowid);
}

function fill(wf: Wf, task_id: string) {
  let item_id = 0;
  for (const [table, row] of Object.entries(ROWS_OF_A_TASK)) {
    const id = insert(wf, table, { task_id, ...row, ...(table === "pr_feedback_replies" ? { item_id } : {}), ...(table === "autonomy_run_dispatches" ? { dispatch_id: `d-${task_id}` } : {}) });
    if (table === "pr_feedback_items") item_id = id;
  }
}

const newTask = (wf: Wf, title: string, parent_task_id?: string) =>
  wf.createTask({ project_root: ROOT, title, source: "adhoc", flags: light, parent_task_id }).task_id;

const addDeployment = (wf: Wf, task_id: string, state = "passed") =>
  insert(wf, "deployments", { task_id, project_root: ROOT, environment: "staging", commit_sha: "a".repeat(40), payload_json: "{}", payload_hash: "h", state, created_at: AT, updated_at: AT });

const rowsOf = (wf: Wf, table: string, task_id: string) => wf.db.prepare(`SELECT * FROM ${table} WHERE task_id=?`).all(task_id);

const snapshot = (wf: Wf, task_id: string) =>
  Object.fromEntries(["tasks", "deployments", ...Object.keys(ROWS_OF_A_TASK)].map((table) => [table, rowsOf(wf, table, task_id)]));

const refusal = (message: RegExp) => (e: unknown) => e instanceof WorkflowError && message.test(e.message);

const tablesReferencingTasks = (wf: Wf) =>
  (wf.db.prepare("SELECT DISTINCT m.name FROM sqlite_master m JOIN pragma_foreign_key_list(m.name) f WHERE m.type='table' AND lower(f.\"table\")='tasks'").all() as { name: string }[])
    .map((r) => r.name)
    .filter((name) => name !== "tasks")
    .sort();

test("every table that references tasks is handled by deleteTask", () => {
  const wf = new Workflow();
  const referencing = tablesReferencingTasks(wf);
  assert.ok(referencing.includes("review_cycles"));
  const handled = new Set<string>([...TABLES_DELETED_WITH_TASK, ...TABLES_THAT_BLOCK_DELETION]);
  assert.deepEqual(referencing.filter((t) => !handled.has(t)), [], "add the table to TABLES_DELETED_WITH_TASK in tasks.ts, children before the rows they reference");
  assert.deepEqual([...TABLES_DELETED_WITH_TASK].filter((t) => !(t in ROWS_OF_A_TASK)), [], "add a row for the table to ROWS_OF_A_TASK in this test");
});

test("deleting a task leaves no row behind in any table and does not touch another task", () => {
  const wf = new Workflow();
  const gone = newTask(wf, "gone");
  const kept = newTask(wf, "kept");
  fill(wf, gone);
  fill(wf, kept);
  addDeployment(wf, kept);
  const before = snapshot(wf, kept);
  assert.deepEqual(wf.deleteTask(gone).removed, [gone]);
  for (const [table, rows] of Object.entries(snapshot(wf, gone))) assert.deepEqual(rows, [], table);
  assert.deepEqual(snapshot(wf, kept), before);
  assert.deepEqual(wf.db.prepare("PRAGMA foreign_key_check").all(), []);
});

test("deleting a task with its children clears the rows of both", () => {
  const wf = new Workflow();
  const parent = newTask(wf, "parent");
  const child = newTask(wf, "child", parent);
  fill(wf, parent);
  fill(wf, child);
  assert.deepEqual(wf.deleteTask(parent, true).removed.sort(), [parent, child].sort());
  for (const id of [parent, child])
    for (const [table, rows] of Object.entries(snapshot(wf, id))) assert.deepEqual(rows, [], table);
});

test("a child that has its own children is refused by name, and removing it first works", () => {
  const wf = new Workflow();
  const parent = newTask(wf, "parent");
  const child = newTask(wf, "child", parent);
  const grandchild = newTask(wf, "grandchild", child);
  assert.throws(() => wf.deleteTask(parent, true), refusal(new RegExp(`${child}.*${grandchild}`)));
  for (const id of [parent, child, grandchild]) assert.equal(wf.getTask(id).task_id, id);
  wf.deleteTask(child, true);
  assert.deepEqual(wf.deleteTask(parent).removed, [parent]);
});

test("a failure in the middle leaves the task, its rows and its files whole", () => {
  const wf = new Workflow();
  const parent = newTask(wf, "parent");
  const child = newTask(wf, "child", parent);
  const artifact = wf.recordArtifact(parent, "requirement", "# Requirement");
  fill(wf, parent);
  fill(wf, child);
  const before = [snapshot(wf, parent), snapshot(wf, child)];
  wf.db.exec(`CREATE TEMP TRIGGER refuse_delete BEFORE DELETE ON tasks WHEN OLD.task_id='${parent}' BEGIN SELECT RAISE(ABORT, 'forced failure'); END`);
  assert.throws(() => wf.deleteTask(parent, true), /forced failure/);
  assert.deepEqual([snapshot(wf, parent), snapshot(wf, child)], before);
  assert.ok(existsSync(artifact.path));
  wf.db.exec("DROP TRIGGER refuse_delete");
  assert.equal(wf.deleteTask(parent, true).removed.length, 2);
});

test("a task with a deploy record is refused and keeps every row, also as a child", () => {
  const wf = new Workflow();
  const parent = newTask(wf, "parent");
  const child = newTask(wf, "child", parent);
  fill(wf, child);
  addDeployment(wf, child);
  const before = snapshot(wf, child);
  for (const attempt of [() => wf.deleteTask(child), () => wf.deleteTask(parent, true)])
    assert.throws(attempt, refusal(new RegExp(`${child}.*deploy record`)));
  assert.deepEqual(snapshot(wf, child), before);
});

test("rows that belong to the repo outlive the task", () => {
  const wf = new Workflow();
  const id = newTask(wf, "source");
  insert(wf, "memory_candidates", { project_root: ROOT, task_id: id, target: "learning", note: "n", status: "applied", created_at: AT });
  insert(wf, "db_schema_proposals", { project_root: ROOT, task_id: id, database: "shop", engine: "postgres", path: "db-shop.md", content: "c", summary_json: "{}", status: "applied", created_at: AT });
  insert(wf, "autonomy_runs", { run_id: "run-1", project_root: ROOT, started_at: AT, max_dispatches: 1, status: "finished" });
  insert(wf, "review_marks", { project_root: ROOT, created_at: AT });
  const tables = ["memory_candidates", "db_schema_proposals", "autonomy_runs", "review_marks"];
  const read = () => tables.map((table) => wf.db.prepare(`SELECT * FROM ${table} WHERE project_root=?`).all(ROOT));
  const before = read();
  wf.deleteTask(id);
  assert.deepEqual(read(), before);
  assert.ok(before.every((rows) => rows.length === 1));
});
