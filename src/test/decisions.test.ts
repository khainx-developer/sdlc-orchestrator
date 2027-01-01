import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const dir = mkdtempSync(join(tmpdir(), "sdlc-decisions-"));
process.env.SDLC_DATA_DIR = dir;
process.env.SDLC_CONFIG = join(dir, "config.json");
const PLATFORM_ROOT = process.platform === "win32" ? "D:/work" : "/work";
writeFileSync(process.env.SDLC_CONFIG, JSON.stringify({ default_platform: "x", projects: { [`${PLATFORM_ROOT}/Suite`]: { child_repos: ["api"] } } }));

const { Workflow } = await import("../plugins/sdlc/workflow/service.js");
(await import("./auto-assess.js")).autoAssessAll(Workflow);
const store = await import("../plugins/sdlc/stores/decisions.js");
const { allowDecisionCandidates } = await import("../plugins/sdlc/workflow/open.js");
const { analysisPrompt, codingPrompt, loadSkill } = await import("../plugins/sdlc/dispatch/prompt.js");
const { sessionContext } = await import("../plugins/sdlc/dispatch/context.js");

const flags = { files_affected: 6, reversible: true, breaking: true, has_precedent: false, requirement_clarity: "high" as const };
const RULE = "Write orders only through OrderService; never insert into the orders table from a controller";
const REQ = "# Requirement: x\n\n## Acceptance Criteria\n1. a failing send is retried 3 times\n2. a permanent failure returns false\n\n## Open Questions\nNone.\n";
const withCheck = (...lines: string[]) => `${REQ}\n## Decision Check\n${lines.join("\n")}\n`;
let repos = 0;
const newRoot = () => `${PLATFORM_ROOT}/decisions-${++repos}`;
const wf = new Workflow();
const task = (root: string) => wf.createTask({ project_root: root, title: "Import orders", source: "adhoc", flags });
const blocked = (id: string, to: string) => wf.gates.blockReason(wf.shape(wf.row(id)), to, wf.policy());

test("a decision is recorded with an id and reaches every kind of session", () => {
  const root = newRoot();
  const r = wf.decisions.record({ project_root: root, rule: RULE, why: "an import skipped validation", decided_by: "me" });
  assert.equal(r.decision.id, "D1");
  assert.equal(wf.decisions.record({ project_root: root, rule: RULE, decided_by: "me" }).duplicate, true);
  const ctx = sessionContext({ projectRoot: root });
  assert.match(ctx.decisions!, /D1: Write orders only through OrderService[\s\S]*Why: an import skipped validation/);
  const analysis = analysisPrompt({ skill: "plan-creation", skillBody: "B", instructions: "I", projectRoot: root, readRoots: [], decisions: ctx.decisions });
  const coding = codingPrompt({ instructions: "I", projectRoot: root, branch: "b", readRoots: [], decisions: ctx.decisions });
  for (const p of [analysis, coding]) assert.match(p, /=== PROJECT DECISIONS[\s\S]*D1: Write orders/);
  assert.match(coding, /cannot be built without breaking one, stop/);
  assert.doesNotMatch(analysisPrompt({ skill: "s", skillBody: "B", instructions: "I", projectRoot: root, readRoots: [] }), /=== PROJECT DECISIONS/);
});

test("the rules every template shares come from the server, only for the sections the template has", () => {
  const prompt = (skill: string) => analysisPrompt({ skill, skillBody: loadSkill(skill).body, instructions: "I", projectRoot: "/r", readRoots: [] });
  for (const s of ["requirement-analysis", "design-analysis", "plan-creation"]) {
    assert.match(prompt(s), /TEMPLATE RULES[\s\S]*real Markdown[\s\S]*DECISION CHECK\.[\s\S]*durable fact/, s);
    assert.doesNotMatch(loadSkill(s).body, /durable fact|real Markdown/, s);
  }
  assert.match(prompt("code-review"), /real Markdown[\s\S]*durable fact/);
  assert.doesNotMatch(prompt("code-review"), /DECISION CHECK\./);
  for (const s of ["assessment-analysis", "claim-verification"]) assert.doesNotMatch(prompt(s), /TEMPLATE RULES/, s);
});

test("a document that skips a decision cannot leave its stage, and one that accounts for it can", () => {
  const root = newRoot();
  wf.decisions.record({ project_root: root, rule: RULE, decided_by: "me" });
  const t = task(root);
  const pass = (stage: string, body: string) => { wf.recordArtifact(t.task_id, stage, body); wf.approve(t.task_id, stage, "me"); };
  pass("requirement", REQ);
  assert.match(blocked(t.task_id, "design")!, /decisions gate: D1 is not in "## Decision Check"/);
  pass("requirement", withCheck("- **D1** — follows"));
  assert.match(blocked(t.task_id, "design")!, /without saying how/);
  pass("requirement", withCheck("- **D1** — follows — AC1 keeps the validation"));
  assert.equal(blocked(t.task_id, "design"), null);
  wf.transition(t.task_id, "plan", "skip design");
  pass("plan", "# Plan\n");
  pass("design", "# Design\n");
  assert.match(blocked(t.task_id, "implementation")!, /decisions gate: D1/);
  pass("plan", "# Plan\n\n## Decision Check\n- **D1** — not applicable — no order is written\n");
  assert.equal(blocked(t.task_id, "implementation"), null);
});

test("a project with no decision is not gated", () => {
  const t = task(newRoot());
  wf.recordArtifact(t.task_id, "requirement", REQ);
  wf.approve(t.task_id, "requirement", "me");
  assert.equal(wf.decisions.gate(t.task_id, "requirement").state, "off");
  assert.equal(blocked(t.task_id, "design"), null);
});

test("only the user's answer lets a document break a decision", () => {
  const root = newRoot();
  wf.decisions.record({ project_root: root, rule: RULE, decided_by: "me" });
  const t = wf.createTask({ project_root: root, title: "Import orders", source: "adhoc", flags: { ...flags, breaking: false } });
  wf.recordArtifact(t.task_id, "requirement", withCheck("- **D1** — conflict — needs a bulk insert"));
  assert.match(wf.decisions.gate(t.task_id, "requirement").problems[0], /marked conflict without a question/);
  const asking = withCheck("- **D1** — conflict — Q1").replace("None.", "- **Q1.** May the import bypass OrderService?\n  - Suggested default: follow the decision\n- **Q2.** Which tenant?\n  - Suggested default: all");
  wf.recordArtifact(t.task_id, "requirement", asking);
  assert.match(wf.decisions.gate(t.task_id, "requirement").problems[0], /has not answered Q1/);
  assert.deepEqual(wf.acceptSuggestedAnswers(t.task_id, "requirement"), ["Q2"], "the server never accepts a suggestion on a conflict");
  wf.answerQuestions(t.task_id, "requirement", [{ id: "Q1", answer: "yes, for this import only" }]);
  assert.equal(wf.decisions.gate(t.task_id, "requirement").state, "passed");
  wf.recordArtifact(t.task_id, "plan", "# Plan\n\n## Decision Check\n- **D1** — conflict — requirement Q1\n");
  assert.equal(wf.decisions.gate(t.task_id, "plan").state, "passed", "the answer given once holds for the later documents");
  wf.recordArtifact(t.task_id, "plan", "# Plan\n\n## Decision Check\n- **D1** — conflict — requirement Q7\n");
  assert.match(wf.decisions.gate(t.task_id, "plan").problems[0], /requirement has no question Q7/);
});

test("the gate is waived only with a reason, for one version", () => {
  const root = newRoot();
  wf.decisions.record({ project_root: root, rule: RULE, decided_by: "me" });
  const t = task(root);
  wf.recordArtifact(t.task_id, "requirement", REQ);
  assert.throws(() => wf.waiveGate(t.task_id, "decisions", "ok"), /reason/);
  wf.waiveGate(t.task_id, "decisions", "a throwaway spike, never merged");
  assert.equal(wf.decisions.gate(t.task_id, "requirement").state, "waived");
  wf.recordArtifact(t.task_id, "requirement", REQ);
  assert.equal(wf.decisions.gate(t.task_id, "requirement").state, "failed");
});

test("an autonomous run cannot add or retire a decision, and secrets are redacted", () => {
  const root = newRoot();
  assert.throws(() => wf.decisions.record({ project_root: root, rule: RULE, decided_by: "autonomous:run_1" }), /never adds or retires/);
  const r = wf.decisions.record({ project_root: root, rule: "Call the gateway with key ghp_abcdefghijklmnopqrstuvwxyz0123456789 only from jobs", decided_by: "me" });
  assert.doesNotMatch(r.decision.rule, /ghp_/);
  assert.throws(() => wf.decisions.retire(root, "D1", "autonomous:run_1", "it does not hold any more"), /never adds or retires/);
  assert.throws(() => wf.decisions.retire(root, "D1", "me", ""), /reason/);
});

test("a retired decision is no longer enforced and its id is not reused", () => {
  const root = newRoot();
  wf.decisions.record({ project_root: root, rule: RULE, decided_by: "me" });
  wf.decisions.retire(root, "d1", "me", "orders moved to another system");
  assert.equal(store.decisionsText(root), null);
  assert.equal(wf.decisions.record({ project_root: root, rule: RULE, decided_by: "me" }).decision.id, "D2");
  const listed = wf.decisions.list(root);
  assert.deepEqual([listed.in_force.map((d) => d.id), listed.retired.map((d) => d.id)], [["D2"], ["D1"]]);
});

test("a child repo also follows its workspace's decisions and the global ones", () => {
  const suite = `${PLATFORM_ROOT}/Suite`, api = `${suite}/api`;
  wf.decisions.record({ project_root: suite, rule: "Services talk over the shared bus", decided_by: "me" });
  wf.decisions.record({ project_root: api, rule: "Handlers hold no business rule", decided_by: "me" });
  const g = wf.decisions.record({ project_root: api, scope: "all", rule: "Every new endpoint has an integration test", decided_by: "me" });
  assert.equal(g.decision.id, "G1");
  assert.deepEqual(store.activeDecisions(api).map((d) => d.id), ["D1", "W1", "G1"]);
  wf.decisions.retire(api, "W1", "me", "the bus is being removed");
  wf.decisions.retire(api, "G1", "me", "only useful inside the suite");
  assert.deepEqual(store.activeDecisions(api).map((d) => d.id), ["D1"]);
});

test("the cap refuses one more decision, and a broken file is an error, not silence", () => {
  const root = newRoot();
  for (let i = 0; i < store.MAX_ACTIVE_DECISIONS; i++) wf.decisions.record({ project_root: root, rule: `rule number ${i}`, decided_by: "me" });
  assert.throws(() => wf.decisions.record({ project_root: root, rule: "one too many", decided_by: "me" }), /cap 30/);
  const other = newRoot();
  writeFileSync(store.decisionsFile(other), "{ not json");
  assert.throws(() => store.activeDecisions(other), /cannot be enforced/);
});

test("a proposed decision is in force only after the user approves the candidate", () => {
  const root = newRoot();
  const t = task(root);
  const c = wf.candidates.record({ project_root: root, target: "decision", note: RULE, evidence: "sent back from review", task_id: t.task_id });
  assert.equal(store.decisionsText(root), null);
  assert.match(wf.candidates.list(root).candidates[0].apply_with, /record_decision/);
  assert.throws(() => wf.candidates.resolve(c.id!, "applied"), /record_decision/);
  const r = wf.decisions.record({ project_root: root, candidate_id: c.id, decided_by: "me" });
  assert.deepEqual([r.decision.rule, r.decision.why, r.decision.source_task_id], [RULE, "sent back from review", t.task_id]);
  assert.equal(wf.candidates.list(root).count, 0);
  assert.throws(() => wf.decisions.record({ project_root: root, candidate_id: c.id, decided_by: "me" }), /already applied/);
  assert.equal(wf.candidates.record({ project_root: root, target: "decision", note: `${RULE} or a job` }).duplicate, true);
  const learning = wf.candidates.record({ project_root: root, target: "learning", note: "tickets never name the tenant" });
  assert.throws(() => wf.decisions.record({ project_root: root, candidate_id: learning.id, decided_by: "me" }), /not a decision/);
  assert.throws(() => wf.candidates.record({ project_root: root, target: "decision", action: "remove", note: "x", source_ref: "D1", evidence: "y" }), /only proposed with action add/);
});

test("a database from before decisions accepts the new candidate target and keeps its rows", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE memory_candidates (id INTEGER PRIMARY KEY AUTOINCREMENT, project_root TEXT, target TEXT NOT NULL CHECK (target IN ('repo_instruction','knowledge','learning')), status TEXT)");
  db.exec("INSERT INTO memory_candidates (project_root,target,status) VALUES ('/r','learning','pending')");
  assert.throws(() => db.exec("INSERT INTO memory_candidates (project_root,target,status) VALUES ('/r','decision','pending')"), /CHECK/);
  allowDecisionCandidates(db);
  allowDecisionCandidates(db);
  db.exec("INSERT INTO memory_candidates (project_root,target,status) VALUES ('/r','decision','pending')");
  assert.deepEqual((db.prepare("SELECT id, target FROM memory_candidates ORDER BY id").all() as any[]).map((r) => [r.id, r.target]), [[1, "learning"], [2, "decision"]]);
});

test("decisions are in the daily backup", () => {
  wf.backup();
  const name = readdirSync(join(dir, "backups")).find((n) => n.startsWith("decisions-"));
  assert.ok(name && existsSync(join(dir, "backups", name)));
});
