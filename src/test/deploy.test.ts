import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.SDLC_DATA_DIR = mkdtempSync(join(tmpdir(), "sdlc-deploy-"));
const { Workflow } = await import("../plugins/sdlc/workflow/service.js");
(await import("./auto-assess.js")).autoAssessAll(Workflow);
const { FeatureOffError } = await import("../plugins/sdlc/workflow/features.js");

const ROOT = "D:/work/DeployRepo";
const cfgFile = join(process.env.SDLC_DATA_DIR!, "config.json");
const ON = { features: { ci_gate: true, deploy: true }, ci_required_checks: ["build"], deploy_workflow: "deploy.yml", deploy_environments: ["staging", "production"], deploy_verify_checks: ["staging:smoke", "production:smoke"] };
const config = (project: object = {}) => writeFileSync(cfgFile, JSON.stringify({ default_platform: "claude", platforms: {}, projects: { [ROOT]: project } }));
const light = { files_affected: 1, reversible: true, breaking: false, has_precedent: true, requirement_clarity: "high" as const };
const SHA = "a".repeat(40), SHA2 = "b".repeat(40);

function doneTask(wf: InstanceType<typeof Workflow>, opts: { ci?: "pass" | "waive" | "none"; extra?: object } = {}) {
  const id = wf.createTask({ project_root: ROOT, title: "ship it", source: "adhoc", flags: light, linked_refs: { pr_number: 7 }, ...(opts.extra ?? {}) }).task_id;
  wf.transition(id, "test", "code"); wf.transition(id, "review", "green");
  if ((opts.ci ?? "pass") === "pass") wf.handleCiResult(id, { pr_number: 7, checks: [{ name: "build", state: "success", required: true }] });
  if (opts.ci === "waive") wf.waiveCiGate(id, "no CI on this repo");
  if (opts.ci === "none") { config({ ...ON, features: { pr_feedback: false, ci_gate: false, deploy: false } }); wf.transition(id, "done", "x"); config(ON); return id; }
  wf.transition(id, "done", "merged");
  return id;
}
function fresh(project: object) {
  config(project);
  const wf = new Workflow();
  wf.db.exec("DELETE FROM deployments");
  return wf;
}
const smoke = (state = "success") => [{ name: "smoke", state }];
function runTo(wf: InstanceType<typeof Workflow>, id: string, env: string, sha: string, state = "success", checks = smoke()) {
  const p: any = wf.deploys.propose(id, env, sha);
  if (p.needs_human_approval) wf.deploys.approve(p.deploy_id, "Dana");
  wf.deploys.recordStarted(p.deploy_id, "https://ci.example.test/run/1");
  return wf.deploys.recordResult(p.deploy_id, state, checks) as any;
}

test("deploy is off by default and refuses every tool; it needs ci_gate and a workflow before it can be on", () => {
  const wf = fresh({});
  const id = doneTask(wf, { ci: "none" });
  config();
  assert.throws(() => wf.deploys.propose(id, "production", SHA), FeatureOffError);
  assert.throws(() => wf.deploys.list(ROOT), FeatureOffError);
  config({ features: { deploy: true }, deploy_workflow: "deploy.yml" });
  assert.throws(() => wf.deploys.propose(id, "production", SHA), /option ci_gate/);
  config({ features: { ci_gate: true, deploy: true } });
  assert.throws(() => wf.deploys.propose(id, "production", SHA), /deploy_workflow/);
});

test("no deploy before the task is done or CI passed (or the human waived it)", () => {
  const wf = fresh(ON);
  const early = wf.createTask({ project_root: ROOT, title: "not done", source: "adhoc", flags: light }).task_id;
  assert.throws(() => wf.deploys.propose(early, "staging", SHA), /task that is done/);
  const noCi = doneTask(wf, { ci: "none" });
  assert.throws(() => wf.deploys.propose(noCi, "staging", SHA), /before CI passed/);
  const waived = doneTask(wf, { ci: "waive" });
  assert.equal((wf.deploys.propose(waived, "staging", SHA) as any).state, "approved");
  assert.throws(() => wf.deploys.propose(waived, "qa", SHA), /not one of/);
  assert.throws(() => wf.deploys.propose(waived, "staging", "not-a-hash"), /merge commit/);
});

test("no production before staging is verified for that commit; unverified and failed deploys do not unlock it", () => {
  const wf = fresh(ON);
  const id = doneTask(wf);
  assert.throws(() => wf.deploys.propose(id, "production", SHA), /staging verified for commit/);
  assert.equal(runTo(wf, id, "staging", SHA, "success", []).state, "unverified");
  assert.throws(() => wf.deploys.propose(id, "production", SHA), /staging verified/);
  assert.equal(runTo(wf, id, "staging", SHA, "success", smoke("failure")).state, "failed");
  assert.equal(runTo(wf, id, "staging", SHA).state, "passed");
  assert.throws(() => wf.deploys.propose(id, "production", SHA2), /staging verified for commit bbbbbbbbbbbb/);
  const p: any = wf.deploys.propose(id, "production", SHA);
  assert.equal(p.state, "proposed");
  assert.equal(p.payload.pipeline, "deploy.yml");
  assert.equal(p.payload.pr_number, 7);
});

test("only the last environment needs the human's approval, and a run is recorded only after it", () => {
  const wf = fresh(ON);
  const id = doneTask(wf);
  runTo(wf, id, "staging", SHA);
  const p: any = wf.deploys.propose(id, "production", SHA);
  assert.throws(() => wf.deploys.recordStarted(p.deploy_id, "https://ci.example.test/run/2"), /only after the deploy is approved/);
  assert.throws(() => wf.deploys.approve(p.deploy_id, "autonomous:run1"), /autonomous run never approves/);
  assert.throws(() => wf.deploys.approve(p.deploy_id, " "), /human's name/);
  wf.deploys.approve(p.deploy_id, "Dana");
  assert.throws(() => wf.deploys.approve(p.deploy_id, "Dana"), /only a proposed deploy/);
  wf.deploys.recordStarted(p.deploy_id, "https://ci.example.test/run/2");
  assert.throws(() => wf.deploys.propose(id, "production", SHA), /already running/);
});

test("a deploy to an environment already running is refused", () => {
  const wf = fresh(ON);
  const a = doneTask(wf), b = doneTask(wf);
  const p: any = wf.deploys.propose(a, "staging", SHA);
  wf.deploys.recordStarted(p.deploy_id, "https://ci.example.test/run/1");
  assert.throws(() => wf.deploys.propose(b, "staging", SHA2), /already running/);
});

test("a changed commit voids the old approval; a changed pipeline voids it too", () => {
  const wf = fresh(ON);
  const id = doneTask(wf);
  runTo(wf, id, "staging", SHA); runTo(wf, id, "staging", SHA2);
  const first: any = wf.deploys.propose(id, "production", SHA);
  const second: any = wf.deploys.propose(id, "production", SHA2);
  assert.throws(() => wf.deploys.approve(first.deploy_id, "Dana"), /is cancelled/);
  wf.deploys.approve(second.deploy_id, "Dana");
  config({ ...ON, deploy_workflow: "other.yml" });
  assert.throws(() => wf.deploys.recordStarted(second.deploy_id, "https://ci.example.test/run/3"), /no longer matches/);
});

test("results: a pending run stores nothing, an unknown state is never a pass, a missing smoke check is not verified", () => {
  const wf = fresh(ON);
  const id = doneTask(wf);
  const p: any = wf.deploys.propose(id, "staging", SHA);
  wf.deploys.recordStarted(p.deploy_id, "https://ci.example.test/run/1");
  assert.equal((wf.deploys.recordResult(p.deploy_id, "in_progress") as any).state, "started");
  assert.equal((wf.deploys.recordResult(p.deploy_id, "weird-new-state", smoke()) as any).state, "started");
  assert.equal((wf.deploys.recordResult(p.deploy_id, "success", [{ name: "other", state: "success" }]) as any).state, "started");
  assert.equal((wf.deploys.recordResult(p.deploy_id, "success", smoke("in_progress")) as any).state, "started");
  const r: any = wf.deploys.recordResult(p.deploy_id, "success", smoke());
  assert.equal(r.state, "passed");
  assert.throws(() => wf.deploys.recordResult(p.deploy_id, "success", smoke()), /was started/);
});

test("no smoke checks configured: deployed but never verified", () => {
  const wf = fresh({ ...ON, deploy_environments: ["production"], deploy_verify_checks: [] });
  const id = doneTask(wf);
  const r = runTo(wf, id, "production", SHA, "success", smoke());
  assert.equal(r.state, "unverified");
  assert.match(r.message, /not verified/);
});

test("a failed production deploy offers a rollback to the last verified commit as a proposal, never applied", () => {
  const wf = fresh({ ...ON, deploy_environments: ["production"] });
  const a = doneTask(wf), b = doneTask(wf);
  assert.equal(runTo(wf, a, "production", SHA).state, "passed");
  const failed = runTo(wf, b, "production", SHA2, "failure", []);
  assert.equal(failed.state, "failed");
  assert.equal(failed.rollback.proposed, true);
  assert.equal(failed.rollback.to_commit, SHA);
  const rows: any = wf.deploys.list(ROOT);
  const rb = rows.deploys.find((d: any) => d.kind === "rollback");
  assert.equal(rb.state, "proposed");
  assert.equal(rb.approved_by, null);
});

test("the output of a smoke check is redacted before it is stored", () => {
  const wf = fresh({ ...ON, deploy_environments: ["production"] });
  const id = doneTask(wf);
  const secret = "ghp_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8";
  const r = runTo(wf, id, "production", SHA, "success", [{ name: "smoke", state: "failure", output: `token ${secret}` } as any]);
  assert.equal(r.state, "failed");
  assert.ok(!JSON.stringify(r).includes(secret));
  const stored = JSON.stringify(wf.db.prepare("SELECT result_json FROM deployments").all());
  assert.ok(!stored.includes(secret));
});

test("an autonomous task never proposes, approves or records a deploy", () => {
  const wf = fresh(ON);
  const id = doneTask(wf);
  const p: any = wf.deploys.propose(id, "staging", SHA);
  wf.db.prepare("UPDATE tasks SET autonomous=1 WHERE task_id=?").run(id);
  assert.throws(() => wf.deploys.propose(id, "staging", SHA2), /never/);
  assert.throws(() => wf.deploys.recordStarted(p.deploy_id, "https://ci.example.test/run/1"), /autonomous run never/);
  assert.throws(() => wf.deploys.recordResult(p.deploy_id, "success", smoke()), /autonomous run never/);
});

test("a hotfix needs its reproduction and an approving review before a production proposal", () => {
  const wf = fresh({ ...ON, deploy_environments: ["production"] });
  const id = doneTask(wf);
  wf.db.prepare("UPDATE tasks SET kind='bug', hotfix=1 WHERE task_id=?").run(id);
  assert.throws(() => wf.deploys.propose(id, "production", SHA), /no reproduction test/);
  wf.db.prepare("UPDATE tasks SET repro_waived_reason=? WHERE task_id=?").run("cannot reproduce here", id);
  assert.throws(() => wf.deploys.propose(id, "production", SHA), /no review yet/);
  wf.db.prepare("INSERT INTO review_cycles (task_id,review_dispatch_id,verdict,findings,action,created_at) VALUES (?,?,?,?,?,?)").run(id, "r1", "approve", "f", "x", new Date().toISOString());
  assert.equal((wf.deploys.propose(id, "production", SHA) as any).state, "proposed");
});

test("process numbers count deploys verified the first time and the time to verified", async () => {
  const { processStats, formatProcessStats } = await import("../plugins/sdlc/workflow/metrics.js");
  const wf = fresh({ ...ON, deploy_environments: ["production"] });
  assert.equal(processStats(wf).deploys.tracked, 0);
  assert.doesNotMatch(formatProcessStats(processStats(wf)), /Deploys verified/);
  const a = doneTask(wf), b = doneTask(wf);
  assert.equal(runTo(wf, a, "production", SHA).state, "passed");
  assert.equal(runTo(wf, b, "production", SHA2, "success", smoke("failure")).state, "failed");
  assert.equal(runTo(wf, b, "production", SHA2).state, "passed");
  const d = processStats(wf).deploys;
  assert.deepEqual([d.tracked, d.first_pass, d.rate, d.hours_to_verified.count], [2, 1, 0.5, 2]);
  assert.match(formatProcessStats(processStats(wf)), /Deploys verified the first time: 50% \(1 of 2 environment/);
});
