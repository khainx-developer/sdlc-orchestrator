import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

process.env.SDLC_DATA_DIR = mkdtempSync(join(tmpdir(), "sdlc-cimig-"));
const { Workflow } = await import("../plugins/sdlc/workflow/service.js");
(await import("./auto-assess.js")).autoAssessAll(Workflow);
const { processStats } = await import("../plugins/sdlc/workflow/metrics.js");
const { SCHEMA } = await import("../plugins/sdlc/workflow/schema.js");

const ROOT = "D:/work/MigrationRepo";
writeFileSync(join(process.env.SDLC_DATA_DIR!, "config.json"), JSON.stringify({ default_platform: "claude", platforms: {}, projects: { [ROOT]: { features: { ci_gate: true } } } }));
const light = { files_affected: 1, reversible: true, breaking: false, has_precedent: true, requirement_clarity: "high" as const };
const FUTURE = "2999-01-01T00:00:00.000Z";

const OLD_CI_CYCLES = `CREATE TABLE ci_cycles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL REFERENCES tasks(task_id),
  head_sha TEXT,
  action TEXT NOT NULL,
  failures TEXT NOT NULL,
  created_at TEXT NOT NULL
)`;

function taskInReviewOnOldDatabase(action: string, failures: string) {
  const first = new Workflow();
  const t = first.createTask({ project_root: ROOT, title: "old db", source: "adhoc", flags: light });
  first.transition(t.task_id, "test", "coded");
  first.transition(t.task_id, "review", "tests pass");
  first.db.exec("DROP TABLE ci_cycles");
  first.db.exec(OLD_CI_CYCLES);
  first.db.prepare("INSERT INTO ci_cycles (task_id,head_sha,action,failures,created_at) VALUES (?,?,?,?,?)").run(t.task_id, "abc123", action, failures, FUTURE);
  return { id: t.task_id, reopened: new Workflow() };
}

test("an old ci_cycles row reads: failing comes from failures, state is empty, rows are kept", () => {
  const { id, reopened } = taskInReviewOnOldDatabase("retry_coding", JSON.stringify(["build"]));
  const [row] = reopened.ciHistory(id);
  assert.equal(row.failing.join(","), "build");
  assert.equal(row.state, "");
  assert.equal(row.head_sha, "abc123");
  assert.equal(row.action, "retry_coding");
});

test("an old failures text that is not a JSON list becomes one failing entry; an empty one becomes none", () => {
  const text = taskInReviewOnOldDatabase("retry_coding", "build, lint");
  assert.deepEqual(text.reopened.ciHistory(text.id)[0].failing, ["build, lint"]);
  const empty = taskInReviewOnOldDatabase("passed", "");
  assert.deepEqual(empty.reopened.ciHistory(empty.id)[0].failing, []);
});

test("handle_ci_result works on an old database and the new row sits after the old one", () => {
  const { id, reopened } = taskInReviewOnOldDatabase("retry_coding", JSON.stringify(["build"]));
  const r = reopened.handleCiResult(id, { pr_number: 4, head_sha: "def456", checks: [{ name: "build", state: "success", required: true }] });
  assert.equal(r.action, "passed");
  const history = reopened.ciHistory(id);
  assert.equal(history.length, 2);
  assert.equal(history[1].pr_number, 4);
  assert.equal(history[1].state, "passed");
});

test("tasks stats works on an old database", () => {
  const { reopened } = taskInReviewOnOldDatabase("retry_coding", JSON.stringify(["build"]));
  const stats = processStats(reopened, { projectRoot: ROOT });
  assert.equal(stats.ci.tasks, 1);
});

test("a transition to done works on an old database once the gate is satisfied", () => {
  const { id, reopened } = taskInReviewOnOldDatabase("passed", "[]");
  assert.equal(reopened.transition(id, "done", "merged by human").stage, "done");
});

test("opening the database again changes nothing", () => {
  const { id, reopened } = taskInReviewOnOldDatabase("retry_coding", JSON.stringify(["build"]));
  const again = new Workflow();
  assert.equal(again.ciHistory(id).length, 1);
  assert.equal(reopened.ciHistory(id).length, 1);
});

test("every column a table declares in the schema is added when an older table lacks it", () => {
  const reference = new DatabaseSync(":memory:");
  reference.exec(SCHEMA);
  const tables = (reference.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'search_fts%' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[]).map((t) => t.name);
  const old = new DatabaseSync(join(process.env.SDLC_DATA_DIR!, "gap.db"));
  old.exec("PRAGMA foreign_keys=OFF");
  for (const name of tables.filter((n) => !["tasks", "autonomy_runs", "ci_cycles"].includes(n))) old.exec(`CREATE TABLE ${name} (id INTEGER)`);
  old.close();
  const opened = new Workflow(join(process.env.SDLC_DATA_DIR!, "gap.db"));
  for (const name of tables.filter((n) => !["tasks", "autonomy_runs", "ci_cycles"].includes(n))) {
    const want = (reference.prepare(`PRAGMA table_info(${name})`).all() as { name: string }[]).map((c) => c.name).sort();
    const have = (opened.db.prepare(`PRAGMA table_info(${name})`).all() as { name: string }[]).map((c) => c.name).sort();
    assert.deepEqual(have, want, name);
  }
});
