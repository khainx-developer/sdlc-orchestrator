import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.SDLC_DATA_DIR = mkdtempSync(join(tmpdir(), "sdlc-reqgate-"));
const { Workflow } = await import("../plugins/sdlc/workflow/service.js");
(await import("./auto-assess.js")).autoAssessAll(Workflow);
const { updatePolicy } = await import("../plugins/sdlc/workflow/policy.js");
updatePolicy({ requires_human_approval: [
  { stage: "plan", when: "risky", auto_approve_after_hours: null },
  { stage: "verification", when: "always", auto_approve_after_hours: null },
] });
const { checkRequirement } = await import("../plugins/sdlc/workflow/requirement-gate.js");

const heavy = { files_affected: 20, reversible: true, breaking: false, has_precedent: false, requirement_clarity: "low" as const };
const doc = (criteria: string[], questions = "None.") => `# Requirement: x\n\n## Acceptance Criteria\n${criteria.map((c, i) => `${i + 1}. ${c}`).join("\n")}\n\n## Open Questions\n${questions}\n`;
const GOOD = ["a send that fails twice and then succeeds returns true", "a send that always fails returns false after 3 attempts"];
const task = (wf: InstanceType<typeof Workflow>) => wf.createTask({ project_root: "D:/work/ReqRepo", title: "req", source: "adhoc", flags: heavy }).task_id;

test("the check finds no criteria, criteria that cannot be tested, and unanswered questions", () => {
  assert.equal(checkRequirement(doc(GOOD)).ok, true);
  const none = checkRequirement("# Requirement: x\n\n## Goal\nmake it better\n");
  assert.equal(none.ok, false);
  assert.match(none.problems[0], /no acceptance criteria/);
  const vague = checkRequirement(doc(["the page is fast", "it is user-friendly and robust", "the page loads in under 2 seconds", "an invalid email shows the error \"enter a valid address\""]));
  assert.deepEqual(vague.weak.map((w) => w.split(":")[0]), ["AC1", "AC2"], "a vague word with no number, quote or named outcome is weak; one with a number or an outcome is not");
  assert.match(vague.problems[0], /cannot be tested as written.*AC1, AC2/);
  assert.equal(checkRequirement(doc(["works"])).weak.length, 1, "too short");
  const q = checkRequirement(doc(GOOD, "- **Q1.** Which queue?\n  - Why it matters: x\n  - Suggested default: the default one\n- **Q2.** Retry how often?"));
  assert.deepEqual(q.open_questions.map((x) => x.id), ["Q1", "Q2"]);
  assert.match(q.problems.join(" "), /2 open question\(s\) are unanswered: Q1, Q2/);
});

test("a task cannot leave requirement with a failing document; the reason shows in the allowed-transitions list", () => {
  const wf = new Workflow();
  const id = task(wf);
  wf.recordArtifact(id, "requirement", doc(["the page is fast"]));
  assert.equal(wf.requirementGate(id).state, "failed");
  assert.throws(() => wf.transition(id, "design", "go"), /requirement quality gate: .*cannot be tested as written/);
  assert.throws(() => wf.transition(id, "plan", "go"), /requirement quality gate/);
  const v = wf.validTransitions(id).find((x) => x.stage === "design")!;
  assert.equal(v.allowed, false);
  assert.match(v.blocked_by ?? "", /requirement quality gate/);
  assert.equal(wf.transition(id, "cancelled", "dropped").stage, "cancelled", "cancel is never blocked");
});

test("answering the open questions lets the task through; a revised document is checked again", () => {
  const wf = new Workflow();
  const id = task(wf);
  wf.recordArtifact(id, "requirement", doc(GOOD, "- **Q1.** Which queue?\n  - Why it matters: x\n  - Suggested default: the default one"));
  assert.throws(() => wf.transition(id, "design", "go"), /1 open question\(s\) are unanswered: Q1/);
  wf.answerQuestions(id, "requirement", [], ["Q1"]);
  assert.equal(wf.requirementGate(id).state, "passed");
  assert.equal(wf.transition(id, "design", "go").stage, "design");
  const id2 = task(wf);
  wf.recordArtifact(id2, "requirement", doc(GOOD));
  wf.recordArtifact(id2, "requirement", doc(["it is easy"]));
  assert.equal(wf.requirementGate(id2).version, 2, "the latest version is the one checked");
  assert.throws(() => wf.transition(id2, "design", "go"), /requirement quality gate/);
});

test("only the human overrules the gate: with a reason, logged, for that version only, never in an autonomous run", () => {
  const wf = new Workflow();
  const id = task(wf);
  assert.equal(wf.requirementGate(id).state, "no_document");
  assert.throws(() => wf.waiveRequirementGate(id, "no document yet at all"), /no requirement document/);
  wf.recordArtifact(id, "requirement", doc(GOOD));
  assert.throws(() => wf.waiveRequirementGate(id, "nothing is wrong here"), /nothing to waive/);
  wf.recordArtifact(id, "requirement", doc(["it is easy"]));
  assert.throws(() => wf.waiveRequirementGate(id, "short"), /reason/);
  const r: any = wf.waiveRequirementGate(id, "The ticket owner confirmed these in the call; criteria follow in the plan");
  assert.equal(r.gate.state, "waived");
  assert.match(r.gate.waived_reason, /ticket owner confirmed/);
  assert.equal(wf.transition(id, "design", "go").stage, "design");
  const id2 = task(wf);
  wf.recordArtifact(id2, "requirement", doc(["it is easy"]));
  wf.waiveRequirementGate(id2, "The human accepted the vague wording for now");
  wf.recordArtifact(id2, "requirement", doc(["it is simple"]));
  assert.equal(wf.requirementGate(id2).state, "failed", "a revision voids the waiver");
  const auto = task(wf);
  wf.recordArtifact(auto, "requirement", doc(["it is easy"]));
  wf.db.prepare("UPDATE tasks SET autonomous=1 WHERE task_id=?").run(auto);
  assert.throws(() => wf.waiveRequirementGate(auto, "an autonomous run tries to overrule"), /autonomous run never waives/);
  assert.throws(() => wf.transition(auto, "design", "go"), /In an autonomous run park the task instead/);
});

test("a task with no requirement document, or one that never enters the requirement stage, is not affected", () => {
  const wf = new Workflow();
  const id = task(wf);
  assert.equal(wf.transition(id, "design", "no document yet: the heavy pipeline rules decide, not this gate").stage, "design");
  const light = wf.createTask({ project_root: "D:/work/ReqRepo", title: "small", source: "adhoc", flags: { ...heavy, files_affected: 1, has_precedent: true, requirement_clarity: "high" } });
  assert.equal(light.stage, "implementation");
  assert.equal(wf.transition(light.task_id, "test", "coded").stage, "test");
});

test("waive_gate routes to the gate it names and refuses a gate it does not know", () => {
  const wf = new Workflow();
  const id = task(wf);
  wf.recordArtifact(id, "requirement", doc(["it is easy"]));
  const r: any = wf.waiveGate(id, "requirement", "The human accepted the vague wording for now");
  assert.equal(r.gate.state, "waived");
  assert.throws(() => wf.waiveGate(id, "requirement", "short"), /nothing to waive|reason/);
  assert.throws(() => wf.waiveGate(id, "ci", "a reason that is long enough"), /ci_gate|feature|off/i);
  assert.throws(() => wf.waiveGate(id, "deploy" as never, "a reason that is long enough"), /unknown gate 'deploy'/);
});
