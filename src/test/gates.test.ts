import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.SDLC_DATA_DIR = mkdtempSync(join(tmpdir(), "sdlc-gates-"));
const { Workflow } = await import("../plugins/sdlc/workflow/service.js");
(await import("./auto-assess.js")).autoAssessAll(Workflow);
const { isHeavy, isRisky } = await import("../plugins/sdlc/workflow/gates.js");

const light = { files_affected: 1, reversible: true, breaking: false, has_precedent: true, requirement_clarity: "high" as const };
const risky = { ...light, breaking: true };
const REQ = "# Requirement: x\n\n## Acceptance Criteria\n1. a failing send is retried 3 times\n2. a permanent failure returns false\n\n## Open Questions\nNone.\n";

const blockOf = (wf: InstanceType<typeof Workflow>, id: string, to: string) => wf.gates.blockReason(wf.shape(wf.row(id)), to, wf.policy());

test("a transition the policy does not list is blocked, and the allowed ones carry no reason", () => {
  const wf = new Workflow();
  const t = wf.createTask({ project_root: "/r", title: "a", source: "adhoc", flags: light });
  assert.match(blockOf(wf, t.task_id, "done")!, /policy does not allow implementation -> done/);
  assert.equal(blockOf(wf, t.task_id, "test"), null);
  const listed = wf.gates.validTransitions(t.task_id);
  assert.deepEqual(listed, wf.validTransitions(t.task_id));
  assert.ok(listed.some((x) => x.stage === "test" && x.allowed));
});

test("a stage that needs human approval blocks leaving it until approved, and a revision voids the approval", () => {
  const wf = new Workflow();
  const t = wf.createTask({ project_root: "/r", title: "h", source: "adhoc", flags: risky });
  for (const s of ["requirement", "design", "plan"]) wf.recordArtifact(t.task_id, s, s === "requirement" ? REQ : `${s} body`);
  wf.approve(t.task_id, "requirement", "me");
  wf.transition(t.task_id, "plan", "skip");
  const shape = wf.shape(wf.row(t.task_id));
  assert.ok(wf.gates.requiredGate(shape, "plan", wf.policy()));
  assert.equal(wf.gates.isApproved(t.task_id, "plan"), false);
  assert.match(blockOf(wf, t.task_id, "implementation")!, /requires human approval/);
  wf.approve(t.task_id, "plan", "me");
  assert.equal(wf.gates.isApproved(t.task_id, "plan"), true);
  assert.equal(blockOf(wf, t.task_id, "implementation"), null);
  wf.recordArtifact(t.task_id, "plan", "revised");
  assert.equal(wf.gates.isApproved(t.task_id, "plan"), false);
  assert.match(blockOf(wf, t.task_id, "implementation")!, /requires human approval/);
});

test("a heavy task is blocked from implementation while a heavy-pipeline artifact is missing", () => {
  const wf = new Workflow();
  const t = wf.createTask({ project_root: "/r", title: "h", source: "adhoc", flags: risky });
  wf.recordArtifact(t.task_id, "requirement", REQ);
  wf.approve(t.task_id, "requirement", "me");
  wf.transition(t.task_id, "plan", "skip to plan");
  wf.approve(t.task_id, "plan", "me");
  assert.match(blockOf(wf, t.task_id, "implementation")!, /heavy task: '.*' artifact missing/);
});

test("the requirement quality gate blocks leaving requirement while it fails", () => {
  const wf = new Workflow();
  const t = wf.createTask({ project_root: "/r", title: "h", source: "adhoc", flags: risky });
  wf.recordArtifact(t.task_id, "requirement", "# Requirement: x\n\nvague text\n");
  wf.approve(t.task_id, "requirement", "me");
  assert.match(blockOf(wf, t.task_id, "design")!, /requirement quality gate/);
});

test("every task needs the human's approval to leave the requirement and the design; a revision voids it", () => {
  const wf = new Workflow();
  for (const flags of [light, risky]) {
    const t = wf.createTask({ project_root: "/r", title: "h", source: "adhoc", flags });
    const shape = () => wf.shape(wf.row(t.task_id));
    assert.ok(wf.gates.requiredGate(shape(), "requirement", wf.policy()));
    assert.ok(wf.gates.requiredGate(shape(), "design", wf.policy()));
    wf.recordArtifact(t.task_id, "requirement", REQ);
    assert.equal(wf.gates.isApproved(t.task_id, "requirement"), false);
    wf.approve(t.task_id, "requirement", "me");
    assert.equal(wf.gates.isApproved(t.task_id, "requirement"), true);
    wf.recordArtifact(t.task_id, "requirement", REQ);
    assert.equal(wf.gates.isApproved(t.task_id, "requirement"), false);
  }
  const calm = wf.createTask({ project_root: "/r", title: "c", source: "adhoc", flags: light });
  assert.equal(wf.gates.requiredGate(wf.shape(wf.row(calm.task_id)), "plan", wf.policy()), null);
});

test("heavy and risky are decided from the flags", () => {
  assert.equal(isRisky(light), false);
  assert.equal(isRisky({ ...light, reversible: false }), true);
  assert.equal(isRisky(risky), true);
  assert.equal(isHeavy(light), false);
  assert.equal(isHeavy(risky), Workflow.isHeavy(risky));
});
