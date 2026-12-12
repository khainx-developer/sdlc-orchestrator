import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.SDLC_DATA_DIR = mkdtempSync(join(tmpdir(), "sdlc-ps-"));
const { Workflow } = await import("../plugins/sdlc/workflow/service.js");
const { processStats, formatProcessStats } = await import("../plugins/sdlc/workflow/metrics.js");

const ROOT = "D:/work/StatsRepo";
const at = (h: number) => new Date(Date.UTC(2026, 0, 1) + h * 3_600_000).toISOString();

function seed(wf: InstanceType<typeof Workflow>, id: string, rows: [string, string, number][], created = 0) {
  wf.db.prepare("INSERT INTO tasks (task_id,project_root,title,source,stage,stage_entered_at,flags_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)")
    .run(id, ROOT, id, "adhoc", rows.at(-1)![1], at(created), "{}", at(created), at(created));
  for (const [from, to, h] of rows) wf.db.prepare("INSERT INTO transitions (task_id,from_stage,to_stage,reason,created_at) VALUES (?,?,?,?,?)").run(id, from, to, "x", at(h));
}

test("stage time, cycle time, and first-pass rates come from the stored cycles", () => {
  const wf = new Workflow();
  seed(wf, "t1", [["requirement", "design", 2], ["design", "done", 12]]);
  seed(wf, "t2", [["requirement", "done", 4]]);
  seed(wf, "t3", [["requirement", "design", 1]]);
  const rc = wf.db.prepare("INSERT INTO review_cycles (task_id,review_dispatch_id,verdict,findings,action,created_at) VALUES (?,?,?,?,?,?)");
  rc.run("t1", "d_00000001", "approve", "", "approved", at(5));
  rc.run("t2", "d_00000002", "changes-requested", "", "sent_back", at(5));
  rc.run("t2", "d_00000003", "approve", "", "approved", at(6));
  const ci = wf.db.prepare("INSERT INTO ci_cycles (task_id,pr_number,state,failing,action,created_at) VALUES (?,?,?,?,?,?)");
  ci.run("t1", 1, "passed", "[]", "ok", at(9));
  ci.run("t2", 2, "failed", "[]", "retry", at(9));
  ci.run("t2", 2, "passed", "[]", "ok", at(10));
  const s = processStats(wf, { projectRoot: ROOT });
  assert.deepEqual(s.tasks, { total: 3, done: 2, bugs: 0, open: 1 });
  assert.deepEqual(s.cycle_hours, { count: 2, median: 4, p90: 12 });
  assert.deepEqual(s.stage_hours.find((x) => x.stage === "requirement"), { stage: "requirement", stays: 3, median: 2, p90: 4 });
  assert.deepEqual([s.review.tasks, s.review.first_pass, s.review.rate, s.review.cycles_per_task], [2, 1, 0.5, 1.5]);
  assert.deepEqual([s.ci.tasks, s.ci.first_pass, s.ci.rate, s.ci.retries], [2, 1, 0.5, 1]);
  assert.match(formatProcessStats(s), /AI review passed the first time: 50% \(1 of 2/);
});

test("scoped to another repo or a short window it shows no data instead of failing", () => {
  const wf = new Workflow();
  assert.equal(processStats(wf, { projectRoot: "D:/work/Nothing" }).tasks.total, 0);
  const s = processStats(wf, { projectRoot: ROOT, days: 0 });
  assert.equal(s.tasks.total, 0);
  assert.match(formatProcessStats(s), /no data/);
});
