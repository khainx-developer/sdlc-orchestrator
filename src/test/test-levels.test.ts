import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.SDLC_DATA_DIR = mkdtempSync(join(tmpdir(), "sdlc-tl-"));
const { Workflow } = await import("../plugins/sdlc/workflow/service.js");
(await import("./auto-assess.js")).autoAssessAll(Workflow);
const { updatePolicy } = await import("../plugins/sdlc/workflow/policy.js");
updatePolicy({ requires_human_approval: [
  { stage: "plan", when: "risky", auto_approve_after_hours: null },
  { stage: "verification", when: "always", auto_approve_after_hours: null },
] });
const { FeatureOffError } = await import("../plugins/sdlc/workflow/features.js");
const { parseTestPlan, checkTestLevels, coverageLines } = await import("../shared/test-levels.js");
const { reviewInstructions } = await import("../plugins/sdlc/dispatch/review.js");

const ROOT = "D:/work/TlRepo";
const cfgFile = join(process.env.SDLC_DATA_DIR!, "config.json");
const config = (project: object = {}) => writeFileSync(cfgFile, JSON.stringify({ default_platform: "claude", platforms: {}, projects: { [ROOT]: project } }));
const on = () => config({ features: { test_levels: true } });
const heavy = { files_affected: 20, reversible: true, breaking: false, has_precedent: false, requirement_clarity: "low" as const };

const REQ = "# Requirement: x\n\n## Acceptance Criteria\n1. a send that fails twice then succeeds returns true\n2. a send that always fails returns false after 3 attempts\n3. the retry delay is 100 ms then 200 ms\n\n## Open Questions\nNone.\n";
const plan = (testPlan: string) => `# Plan: x\n\n## Steps\n1. \`src/a.ts\` — change — why\n\n## Files touched\n- \`src/a.ts\`\n\n## Test Plan\n${testPlan}\n\n## Suggested repo-instruction additions\n- none\n`;
const GOOD = "- [unit] AC1 `retry works`: given 2 failures, expect true (`test/a.test.ts`)\n- [api] AC2 `gives up`: given a dead gateway, expect false (`test/api/a.test.ts`)\n- [none] AC3 the delay is an internal constant already covered by AC1's timing";
function inPlan(wf: InstanceType<typeof Workflow>) {
  const id = wf.createTask({ project_root: ROOT, title: "tl", source: "adhoc", flags: heavy }).task_id;
  wf.recordArtifact(id, "requirement", REQ);
  wf.transition(id, "design", "ok");
  wf.recordArtifact(id, "design", "# Design\nretry helper");
  wf.transition(id, "plan", "ok");
  return id;
}

test("the Test Plan is read: level labels, criterion ids, continuation lines, and the section's own end", () => {
  const items = parseTestPlan(plan("- [unit] AC1, AC2 `x`: given a, expect b\n  continued here\n- [API] AC3 call\n- no label AC1\n1. [e2e] AC2 journey"))!;
  assert.deepEqual(items.map((i) => [i.level, i.criteria]), [["unit", ["AC1", "AC2"]], ["api", ["AC3"]], [null, []], ["e2e", ["AC2"]]]);
  assert.match(items[0].text, /continued here/);
  assert.equal(parseTestPlan("# Plan\n\n## Steps\n1. x"), null);
});

test("the check wants a label, a criterion, a reason for none, only real criteria, and every criterion covered", () => {
  assert.equal(checkTestLevels(plan(GOOD), REQ).ok, true);
  const bad = checkTestLevels(plan("- `retry works`: given 2 failures, expect true\n- [unit] retry again\n- [none] AC3 skip\n- [unit] AC9 `x`: given a, expect b"), REQ);
  const p = bad.problems.join(" | ");
  assert.match(p, /1 Test Plan item\(s\) have no level label/);
  assert.match(p, /name no acceptance criterion/);
  assert.match(p, /a \[none\] item must say why/);
  assert.match(p, /names criteria the requirement does not have: AC9/);
  assert.match(p, /no test covers AC1, AC2/);
  assert.match(checkTestLevels("# Plan\n\n## Steps\n1. x", REQ).problems[0], /no '## Test Plan' section/);
  assert.match(checkTestLevels(plan(""), REQ).problems[0], /lists no tests/);
  assert.equal(checkTestLevels(plan("- [unit] AC1 `x`: given a, expect b"), null).ok, true, "without a requirement only the labels are checked");
  assert.deepEqual(checkTestLevels(plan(GOOD), REQ).coverage, { AC1: ["unit"], AC2: ["api"], AC3: ["none"] });
});

test("with test_levels off nothing changes: no gate, no check, the tools are refused", () => {
  config();
  const wf = new Workflow();
  const id = inPlan(wf);
  wf.recordArtifact(id, "plan", plan("- anything at all"));
  assert.equal(wf.testLevelsGate(id).state, "off");
  assert.equal(wf.transition(id, "implementation", "go").stage, "implementation");
  assert.throws(() => wf.waiveTestLevelsGate(id, "a reason that is long enough"), FeatureOffError);
});

test("with test_levels on a plan cannot start implementation until its Test Plan passes; the reason shows in the allowed transitions", () => {
  on();
  const wf = new Workflow();
  const id = inPlan(wf);
  wf.recordArtifact(id, "plan", plan("- `retry works`: given 2 failures, expect true"));
  assert.equal(wf.testLevelsGate(id).state, "failed");
  assert.throws(() => wf.transition(id, "implementation", "go"), /test levels gate .*no level label/);
  const v = wf.validTransitions(id).find((x) => x.stage === "implementation")!;
  assert.equal(v.allowed, false);
  assert.match(v.blocked_by ?? "", /test levels gate/);
  wf.recordArtifact(id, "plan", plan(GOOD));
  const g = wf.testLevelsGate(id);
  assert.equal(g.state, "passed");
  assert.equal(g.version, 2, "the latest plan is the one checked");
  assert.equal(wf.transition(id, "implementation", "go").stage, "implementation");
});

test("only the human overrules it: a reason, logged, for that plan version, never in an autonomous run; a plan-less task is untouched", () => {
  on();
  const wf = new Workflow();
  const id = inPlan(wf);
  wf.recordArtifact(id, "plan", plan("- `x`: given a, expect b"));
  assert.throws(() => wf.waiveTestLevelsGate(id, "short"), /reason/);
  const r: any = wf.waiveTestLevelsGate(id, "The human accepted unlabelled tests for this spike");
  assert.equal(r.gate.state, "waived");
  assert.match(r.gate.waived_reason, /spike/);
  assert.equal(wf.transition(id, "implementation", "go").stage, "implementation");
  const id2 = inPlan(wf);
  wf.recordArtifact(id2, "plan", plan("- `x`: given a, expect b"));
  wf.waiveTestLevelsGate(id2, "The human accepted unlabelled tests for now");
  wf.recordArtifact(id2, "plan", plan("- `y`: given a, expect b"));
  assert.equal(wf.testLevelsGate(id2).state, "failed", "a revised plan voids the waiver");
  const id3 = inPlan(wf);
  assert.equal(wf.testLevelsGate(id3).state, "no_document");
  assert.throws(() => wf.waiveTestLevelsGate(id3, "there is no plan at all yet"), /no plan/);
  wf.recordArtifact(id3, "plan", plan("- `x`: given a, expect b"));
  wf.db.prepare("UPDATE tasks SET autonomous=1 WHERE task_id=?").run(id3);
  assert.throws(() => wf.waiveTestLevelsGate(id3, "an autonomous run tries to overrule"), /autonomous run never waives/);
  assert.throws(() => wf.transition(id3, "implementation", "go"), /In an autonomous run park the task instead/);
  const light = wf.createTask({ project_root: ROOT, title: "small", source: "adhoc", flags: { ...heavy, files_affected: 1, has_precedent: true, requirement_clarity: "high" } });
  assert.equal(wf.transition(light.task_id, "test", "coded").stage, "test", "a light task has no plan and is not held");
});

test("the reviewer is handed the level of each criterion, and nothing when the plan has no labels", () => {
  const ctx = REQ + "\n" + plan(GOOD);
  const lines = coverageLines(ctx, ["AC1: a", "AC2: b", "AC3: c", "AC4: d"]);
  assert.deepEqual(lines, ["AC1: unit", "AC2: api", "AC3: none", "AC4: not covered"]);
  assert.deepEqual(coverageLines(plan("- plain test"), ["AC1: a"]), []);
  const diff = { base: "main", files: [], stat: "", patch: "", truncated: false, omitted: [] } as any;
  const text = reviewInstructions({ context: ctx, branch: "b", diff, criteria: [], testLevels: lines });
  assert.match(text, /TEST LEVELS BY CRITERION[\s\S]*no API test covers AC2[\s\S]*- AC4: not covered/);
  assert.ok(!reviewInstructions({ context: ctx, branch: "b", diff, criteria: [] }).includes("TEST LEVELS BY CRITERION"));
});
