import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const dir = mkdtempSync(join(tmpdir(), "sdlc-vpol-"));
const data = join(dir, "data");
mkdirSync(data, { recursive: true });
process.env.SDLC_DATA_DIR = data;
process.env.SDLC_CONFIG = join(dir, "config.json");
writeFileSync(process.env.SDLC_CONFIG, JSON.stringify({ projects: {} }));

const { Workflow } = await import("../plugins/sdlc/workflow/service.js");
(await import("./auto-assess.js")).autoAssessAll(Workflow);
const { loadPolicy, updatePolicy, policyPath } = await import("../plugins/sdlc/workflow/policy.js");
const { completedArtifact, dispatchDir, metaFile } = await import("../plugins/sdlc/stores/dispatch-store.js");
const { evidenceDir, updateVerifyState } = await import("../plugins/sdlc/stores/verify-state.js");

const light = { files_affected: 1, reversible: true, breaking: false, has_precedent: true, requirement_clarity: "high" as const };
const REQ = "# Requirement: x\n\n## Acceptance Criteria\n1. a failing send is retried 3 times\n2. a permanent failure returns false\n\n## Open Questions\nNone.\n";
const wf = new Workflow();

const oldPolicy = () => {
  const p = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "..", "config", "policy.default.json"), "utf8"));
  p.stages = p.stages.filter((s: string) => s !== "verification");
  delete p.transitions.verification;
  p.transitions.test = p.transitions.test.filter((s: string) => s !== "verification");
  p.requires_human_approval = p.requires_human_approval.filter((g: any) => g.stage !== "verification");
  return p;
};

test("migration: an old policy.json gets the stage, transitions and gate; a second load changes nothing", () => {
  loadPolicy();
  writeFileSync(policyPath(), JSON.stringify(oldPolicy(), null, 2));
  const p = loadPolicy();
  assert.deepEqual(p.stages.slice(p.stages.indexOf("test"), p.stages.indexOf("test") + 3), ["test", "verification", "review"]);
  assert.deepEqual(p.transitions.test, ["implementation", "verification", "review", "cancelled"]);
  assert.deepEqual(p.transitions.verification, ["implementation", "review", "cancelled"]);
  assert.deepEqual(p.requires_human_approval.find((g) => g.stage === "verification"), { stage: "verification", when: "always", auto_approve_after_hours: null });
  assert.deepEqual(loadPolicy(), p);
});

test("migration: a policy without review gets the stage before its first terminal stage", () => {
  const raw = oldPolicy();
  raw.stages = raw.stages.filter((s: string) => s !== "review");
  delete raw.transitions.review;
  raw.transitions.test = ["implementation", "cancelled"];
  raw.transitions.implementation = ["test", "plan", "cancelled"];
  raw.jira_checkpoints = {};
  writeFileSync(policyPath(), JSON.stringify(raw, null, 2));
  const p = loadPolicy();
  assert.equal(p.stages.indexOf("verification"), p.stages.indexOf("done") - 1);
  assert.ok(p.transitions.test.includes("verification"));
  writeFileSync(policyPath(), JSON.stringify(oldPolicy(), null, 2));
  loadPolicy();
});

test("gate cannot be removed: patches that drop it, relax it or time it out are refused", () => {
  assert.throws(() => updatePolicy({ requires_human_approval: [{ stage: "plan", when: "risky" }] }), /verification stage needs a human approval gate/);
  assert.throws(() => updatePolicy({ requires_human_approval: [{ stage: "verification", when: "risky" }] }), /must be 'always'/);
  assert.throws(() => updatePolicy({ requires_human_approval: [{ stage: "verification", when: "always", auto_approve_after_hours: 1 }] }), /cannot auto-approve/);
  assert.equal(updatePolicy({ max_test_retries: 4 }).max_test_retries, 4);
  assert.ok(loadPolicy().requires_human_approval.some((g) => g.stage === "verification"));
});

function taskInVerification() {
  const t = wf.createTask({ project_root: "/r", title: "v", source: "adhoc", flags: light });
  wf.recordArtifact(t.task_id, "requirement", REQ);
  wf.transition(t.task_id, "test", "x");
  wf.transition(t.task_id, "verification", "x");
  return t.task_id;
}

function verifyDispatch(id: string, task_id: string, over: Record<string, unknown> = {}) {
  const evidence = evidenceDir(task_id, id);
  mkdirSync(evidence, { recursive: true });
  const a = join(evidence, "a.png"), b = join(evidence, "b.png");
  writeFileSync(a, "x"); writeFileSync(b, "x");
  const artifact = [
    "# Verification: x", "", "## Criteria",
    `- **AC1** — met — works — evidence: \`${a}\``,
    `- **AC2** — met — works — evidence: \`${b}\``, "",
  ].join("\n");
  mkdirSync(dispatchDir(id), { recursive: true });
  writeFileSync(metaFile(id), JSON.stringify({
    dispatch_id: id, kind: "verify", task_id, platform: "fake", project_root: "/r", status: "completed", started_at: new Date().toISOString(), finished_at: new Date().toISOString(),
    artifact, verify: { url: "http://app.example.test", headed: true, criteria: [], requirement_version: 1, evidence_dir: evidence, profile_label: "my-api", handover_count: 0, handover_timeout_minutes: 30 }, ...over,
  }));
}

test("AC12 approval: refused from MCP and from a run; the UI path works; verdicts alone approve nothing", () => {
  const id = taskInVerification();
  verifyDispatch("d_aaaaaaa1", id);
  wf.recordVerification(id, "d_aaaaaaa1");
  assert.throws(() => wf.approve(id, "verification", "alice"), /local UI/);
  assert.throws(() => wf.approve(id, "verification", "autonomous:run_1"), /local UI/);
  assert.throws(() => wf.approve(id, "verification", "alice", "mcp"), /local UI/);
  const ev: any[] = wf.checkGates();
  assert.ok(ev.some((e) => e.event === "awaiting_approval" && e.task_id === id && e.stage === "verification"));
  assert.ok(!ev.some((e) => e.event === "auto_approved" && e.task_id === id));
  assert.throws(() => wf.transition(id, "review", "x"), /requires human approval/);
  const version = wf.getArtifact(id, "verification").version;
  assert.equal(wf.approveWaiting(id, "verification", "ui:alice", version).ok, true);
});

test("AC12 transitions: test to verification, verification to review after approval, back to implementation freely", () => {
  const t = wf.createTask({ project_root: "/r", title: "t", source: "adhoc", flags: light });
  wf.transition(t.task_id, "test", "x");
  assert.equal(wf.validTransitions(t.task_id).find((x) => x.stage === "verification")?.allowed, true);
  assert.equal(wf.validTransitions(t.task_id).find((x) => x.stage === "review")?.allowed, true);
  wf.transition(t.task_id, "verification", "x");
  const to = (s: string) => wf.validTransitions(t.task_id).find((x) => x.stage === s)!;
  assert.equal(to("review").allowed, false);
  assert.equal(to("implementation").allowed, true);
  wf.approve(t.task_id, "verification", "ui:alice", "ui");
  assert.equal(to("review").allowed, true);
  assert.equal(wf.transition(t.task_id, "review", "verified").stage, "review");
});

test("AC15 workflow side: an autonomous task cannot enter verification, and a run never approves it", () => {
  const t = wf.createTask({ project_root: "/r", title: "auto", source: "adhoc", flags: light });
  wf.transition(t.task_id, "test", "x");
  const run = wf.autonomy.startRun({ project_root: "/r", task_ids: [t.task_id] }).run;
  assert.equal(wf.validTransitions(t.task_id).find((x) => x.stage === "verification")?.allowed, false);
  assert.throws(() => wf.transition(t.task_id, "verification", "x"), /not available in autopilot/);
  assert.throws(() => wf.autonomy.guardApproval(t.task_id, "verification"), /never approves the verification stage/);
  assert.throws(() => wf.approve(t.task_id, "verification", `autonomous:${run.run_id}`), /local UI/);
});

test("AC16 recording: content is refused, a verify dispatch is stored rebuilt, other kinds and stages are refused", () => {
  const id = taskInVerification();
  assert.throws(() => wf.recordArtifact(id, "verification", "text"), /only from a completed verify dispatch/);
  verifyDispatch("d_aaaaaaa2", id);
  updateVerifyState("d_aaaaaaa2", (s) => { s.handovers.push({ n: 1, reason: "log in with MFA", requested_at: "2026-01-01T10:00:00.000Z", done_at: "2026-01-01T10:05:00.000Z", note: "ok", outcome: "done" }); });
  const rec = wf.recordVerification(id, "d_aaaaaaa2");
  assert.equal(rec.stage, "verification");
  const stored = wf.getArtifact(id, "verification").content;
  assert.match(stored, /- Criteria: 2 met, 0 not met, 0 not verifiable/);
  assert.match(stored, /H1 — log in with MFA/);

  assert.throws(() => completedArtifact(id, "d_aaaaaaa2", "plan"), /only analysis dispatches/);
  verifyDispatch("d_aaaaaaa3", id, { kind: "analysis" });
  assert.throws(() => wf.recordVerification(id, "d_aaaaaaa3"), /takes only a verify dispatch/);
  verifyDispatch("d_aaaaaaa4", id, { status: "failed", error: "boom" });
  assert.throws(() => wf.recordVerification(id, "d_aaaaaaa4"), /is failed/);
  const other = wf.createTask({ project_root: "/r", title: "o", source: "adhoc", flags: light });
  assert.throws(() => wf.recordVerification(other.task_id, "d_aaaaaaa2"), /belongs to task/);
  verifyDispatch("d_aaaaaaa5", id, { artifact: "# Verification: x\n\n## Criteria\n- **AC1** — met — ok — evidence: `nowhere`\n" });
  assert.throws(() => wf.recordVerification(id, "d_aaaaaaa5"), /verification document invalid/);

  wf.recordArtifact(id, "requirement", REQ + "\n3. an audit row is written\n".replace("3.", "AC3:").replace(/^/, ""));
  wf.recordArtifact(id, "requirement", "# Requirement: x\n\n## Acceptance Criteria\n1. a\n2. b\n3. c\n\n## Open Questions\nNone.\n");
  assert.throws(() => wf.recordVerification(id, "d_aaaaaaa2"), /missing verdict for AC3/);
});

test("verifyContext refuses a task with no requirement criteria", () => {
  const t = wf.createTask({ project_root: "/r", title: "n", source: "adhoc", flags: light });
  assert.throws(() => wf.verifyContext(t.task_id), /no requirement with acceptance criteria for this task/);
  wf.recordArtifact(t.task_id, "requirement", "# Requirement\nno criteria here");
  assert.throws(() => wf.verifyContext(t.task_id), /no requirement with acceptance criteria for this task/);
  wf.recordArtifact(t.task_id, "requirement", REQ);
  const c = wf.verifyContext(t.task_id);
  assert.equal(c.criteria.length, 2);
  assert.equal(c.autonomous, false);
});

test("AC21 follow-on: an approved verification moves the task to review", () => {
  const id = taskInVerification();
  wf.approve(id, "verification", "ui:alice", "ui");
  assert.equal(wf.transition(id, "review", "verified").stage, "review");
});
