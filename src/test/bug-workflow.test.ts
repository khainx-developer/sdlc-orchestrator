import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.SDLC_DATA_DIR = mkdtempSync(join(tmpdir(), "sdlc-bug-"));
const { Workflow } = await import("../plugins/sdlc/workflow/service.js");
(await import("./auto-assess.js")).autoAssessAll(Workflow);
const { bugFixGuard } = await import("../plugins/sdlc/workflow/bug.js");
const { FeatureOffError } = await import("../plugins/sdlc/workflow/features.js");
const { metaFile, dispatchDir } = await import("../plugins/sdlc/stores/dispatch-store.js");

const ROOT = "D:/work/BugRepo";
const cfgFile = join(process.env.SDLC_DATA_DIR!, "config.json");
const config = (project: object = {}) => writeFileSync(cfgFile, JSON.stringify({ default_platform: "claude", platforms: {}, projects: { [ROOT]: project } }));
const light = { files_affected: 1, reversible: true, breaking: false, has_precedent: true, requirement_clarity: "high" as const };
const heavy = { files_affected: 20, reversible: true, breaking: false, has_precedent: false, requirement_clarity: "low" as const };

let n = 0;
function dispatch(task_id: string, kind: string, extra: object = {}) {
  const id = `d_${(0xb0000000 + ++n).toString(16)}`;
  mkdirSync(dispatchDir(id), { recursive: true });
  const t = new Date(Date.now() + n * 1000).toISOString();
  writeFileSync(metaFile(id), JSON.stringify({ dispatch_id: id, kind, task_id, platform: "claude", project_root: ROOT, status: "completed", started_at: t, finished_at: t, ...extra }));
  return id;
}
const authored = (task_id: string, extra: object = {}) => dispatch(task_id, "test-authoring", { frozen_files: ["test/bug.test.ts"], ...extra });
const ran = (task_id: string, verdict: string) => dispatch(task_id, "test", { verdict, passed: verdict !== "red" });

function bugTask(wf: InstanceType<typeof Workflow>, extra: object = {}) {
  return wf.createTask({ project_root: ROOT, title: "orders total is wrong", source: "adhoc", flags: light, kind: "bug", ...extra }).task_id;
}

test("a feature task is unchanged: kind feature, no bug view, no guard", () => {
  config();
  const wf = new Workflow();
  const t = wf.createTask({ project_root: ROOT, title: "feature", source: "adhoc", flags: light });
  assert.equal(t.kind, "feature");
  assert.equal(wf.taskView(t.task_id).bug, null);
  assert.equal(bugFixGuard(wf, t.task_id, {}), null);
  assert.throws(() => wf.bugs.recordCannotReproduce(t.task_id, "cannot reproduce it here"), /feature task/);
});

test("a bug has no reproduction at first: no fix dispatch and no move to test", () => {
  config();
  const wf = new Workflow();
  const id = bugTask(wf);
  assert.equal(wf.getTask(id).kind, "bug");
  assert.equal(wf.taskView(id).bug?.reproduction, "missing");
  assert.throws(() => bugFixGuard(wf, id, { target_files: ["src/a.ts"] }), /no reproduction yet/);
  assert.throws(() => wf.transition(id, "test", "coded"), /no reproduction yet/);
  assert.equal(wf.validTransitions(id).find((v) => v.stage === "test")?.allowed, false);
});

test("the reproduction is read from the dispatch records: it needs a written test and a red run that came after it", () => {
  config();
  const wf = new Workflow();
  const id = bugTask(wf);
  const a = authored(id);
  assert.throws(() => wf.bugs.recordReproduction(id, { test_dispatch_id: a, run_dispatch_id: ran(id, "vacuous") }), /'vacuous'.*not 'red'/);
  assert.throws(() => wf.bugs.recordReproduction(id, { test_dispatch_id: a, run_dispatch_id: ran(id, "broken") }), /could not run/);
  assert.throws(() => wf.bugs.recordReproduction(id, { test_dispatch_id: authored(id, { frozen_files: [] }), run_dispatch_id: ran(id, "red") }), /no test files/);
  assert.throws(() => wf.bugs.recordReproduction(id, { test_dispatch_id: authored(id, { status: "failed", error: "x" }), run_dispatch_id: ran(id, "red") }), /must complete first/);
  assert.throws(() => wf.bugs.recordReproduction(id, { test_dispatch_id: ran(id, "red"), run_dispatch_id: ran(id, "red") }), /not a test-authoring/);
  const other = wf.createTask({ project_root: ROOT, title: "other", source: "adhoc", flags: light, kind: "bug" }).task_id;
  assert.throws(() => wf.bugs.recordReproduction(id, { test_dispatch_id: authored(other), run_dispatch_id: ran(id, "red") }), /belongs to task/);
  const early = dispatch(id, "test", { verdict: "red", started_at: "2000-01-01T00:00:00.000Z" });
  assert.throws(() => wf.bugs.recordReproduction(id, { test_dispatch_id: a, run_dispatch_id: early }), /started before the test was written/);
  assert.equal(wf.bugs.view(id)?.reproduction, "missing", "every refusal changes nothing");
  const r: any = wf.bugs.recordReproduction(id, { test_dispatch_id: a, run_dispatch_id: ran(id, "red") });
  assert.deepEqual(r.frozen_files, ["test/bug.test.ts"]);
  assert.equal(wf.bugs.view(id)?.reproduction, "recorded");
  assert.equal(wf.transition(id, "test", "fixed").stage, "test");
});

test("the fix dispatch freezes the recorded test, needs a scope, forces scope_check fail and adds the fix rules", () => {
  config();
  const wf = new Workflow();
  const id = bugTask(wf);
  const a = authored(id);
  wf.bugs.recordReproduction(id, { test_dispatch_id: a, run_dispatch_id: ran(id, "red") });
  assert.throws(() => bugFixGuard(wf, id, {}), /needs target_files/);
  assert.throws(() => bugFixGuard(wf, id, { target_files: ["src/a.ts"], frozen_from_dispatch: authored(id) }), /must be d_b0/);
  const g = bugFixGuard(wf, id, { target_files: ["src/a.ts"] })!;
  assert.equal(g.frozen_from_dispatch, a);
  assert.equal(g.scope_check, "fail");
  assert.match(g.instructions_prefix, /Fix the cause of the bug and nothing else/);
  assert.match(g.instructions_prefix, /Do not edit, delete, skip or weaken it/);
  assert.equal(bugFixGuard(wf, id, { target_files: ["src/a.ts"], frozen_from_dispatch: a })!.frozen_from_dispatch, a);
});

test("cannot-reproduce needs the human's reason, lets the fix run without a frozen test, and is refused for autonomous runs and hotfixes", () => {
  config({ features: { ci_gate: true } });
  const wf = new Workflow();
  const id = bugTask(wf);
  assert.throws(() => wf.bugs.recordCannotReproduce(id, "no"), /reason/);
  const r: any = wf.bugs.recordCannotReproduce(id, "Only happens on the customer's data; not reproducible here");
  assert.equal(wf.bugs.view(id)?.reproduction, "waived");
  const g = bugFixGuard(wf, id, { target_files: ["src/a.ts"] })!;
  assert.equal(g.frozen_from_dispatch, undefined);
  assert.equal(g.scope_check, "fail", "still a minimal fix");
  assert.equal(wf.transition(id, "test", "fixed").stage, "test");
  assert.ok(r.message);
  const auto = bugTask(wf);
  wf.db.prepare("UPDATE tasks SET autonomous=1 WHERE task_id=?").run(auto);
  assert.throws(() => wf.bugs.recordCannotReproduce(auto, "long enough reason here"), /autonomous run never/);
  const hot = bugTask(wf, { hotfix: true });
  assert.throws(() => wf.bugs.recordCannotReproduce(hot, "long enough reason here"), /hotfix is never fixed without/);
});

test("a hotfix starts light, needs ci_gate on, and cannot be done without an approving AI review", () => {
  config();
  const wf = new Workflow();
  assert.throws(() => wf.createTask({ project_root: ROOT, title: "h", source: "adhoc", flags: light, kind: "bug", hotfix: true }), FeatureOffError);
  assert.throws(() => wf.createTask({ project_root: ROOT, title: "h", source: "adhoc", flags: light, hotfix: true }), /kind "bug"/);
  config({ features: { ci_gate: true }, ci_required_checks: ["build"] });
  const id = wf.createTask({ project_root: ROOT, title: "prod outage", source: "adhoc", flags: heavy, kind: "bug", hotfix: true }).task_id;
  assert.equal(wf.getTask(id).stage, "implementation", "a heavy-looking hotfix still skips requirement and design");
  assert.equal(wf.bugs.view(id)?.hotfix, true);
  wf.bugs.recordReproduction(id, { test_dispatch_id: authored(id), run_dispatch_id: ran(id, "red") });
  wf.transition(id, "test", "fixed"); wf.transition(id, "review", "tests pass");
  wf.handleCiResult(id, { pr_number: 9, checks: [{ name: "build", state: "success", required: true }] });
  assert.throws(() => wf.transition(id, "done", "x"), /independent AI review has not approved .*no review yet/);
  const cycle = (verdict: string) => wf.db.prepare("INSERT INTO review_cycles (task_id,review_dispatch_id,verdict,findings,action,created_at) VALUES (?,?,?,?,?,?)").run(id, `r${Math.random()}`, verdict, "f", "x", new Date().toISOString());
  cycle("changes-requested");
  assert.throws(() => wf.transition(id, "done", "x"), /last verdict: changes-requested/);
  cycle("approve");
  assert.equal(wf.transition(id, "done", "reviewed and green").stage, "done");
  config();
  const id2 = wf.createTask({ project_root: ROOT, title: "plain bug", source: "adhoc", flags: light, kind: "bug" }).task_id;
  assert.equal(wf.bugs.view(id2)?.hotfix, false);
});

test("a hotfix review that grades every finding minor is still sent back, because a hotfix needs an approving review", () => {
  config({ features: { ci_gate: true }, ci_required_checks: ["build"] });
  const wf = new Workflow();
  const id = wf.createTask({ project_root: ROOT, title: "prod outage", source: "adhoc", flags: light, kind: "bug", hotfix: true }).task_id;
  wf.bugs.recordReproduction(id, { test_dispatch_id: authored(id), run_dispatch_id: ran(id, "red") });
  wf.transition(id, "test", "fixed"); wf.transition(id, "review", "tests pass");
  const review = dispatch(id, "analysis", { artifact: "## Verdict\nchanges-requested\n\n## Findings\n- **F1 (minor, read-only)** `a.ts:1` - naming - Evidence: the diff - Fix: rename\n" });
  const r: any = wf.handleReviewResult(id, review);
  assert.equal(r.action, "retry_coding");
  assert.equal(wf.getTask(id).stage, "implementation");
});

test("a root cause recorded before lesson mining is left to that session, so the user is asked once", () => {
  config();
  const wf = new Workflow();
  const id = bugTask(wf);
  const before = wf.candidates.list(ROOT).candidates.length;
  const r: any = wf.bugs.recordRootCause(id, { cause: "The total used the net price, not the gross" });
  assert.equal(r.candidate, null);
  assert.equal(wf.candidates.list(ROOT).candidates.length, before);
  assert.match(wf.lessons.evidence(id), /Root cause:\n- The total used the net price/);
});

test("once lesson mining has run, the root cause is parked as a candidate, redacted, never written to a learning", () => {
  config();
  const wf = new Workflow();
  const id = bugTask(wf);
  wf.lessons.markRun(id, null);
  assert.throws(() => wf.bugs.recordRootCause(id, { cause: "short" }), /sentence/);
  const secret = "ghp_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8";
  const r: any = wf.bugs.recordRootCause(id, { cause: `The total used the net price, not the gross, with token ${secret}`, would_have_caught_it: "a test with a taxed item" });
  assert.ok(!JSON.stringify(r).includes(secret));
  assert.equal(wf.bugs.view(id)?.root_cause?.includes("gross"), true);
  const pending = wf.candidates.list(ROOT).candidates;
  assert.equal(pending.length, 1);
  assert.equal(pending[0].target, "learning");
  assert.equal(pending[0].status, "pending");
  assert.match(pending[0].note, /Would have been caught by: a test with a taxed item/);
});
