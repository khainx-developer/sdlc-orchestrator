import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

const dir = mkdtempSync(join(tmpdir(), "sdlc-router-"));
process.env.SDLC_DATA_DIR = dir;

const fake = join(dir, "fake-ai.mjs");
writeFileSync(fake, `
import { readFileSync } from "node:fs";
const [,, promptFile, assessment] = process.argv;
const prompt = readFileSync(promptFile, "utf8");
const skill = /=== SKILL: ([a-z-]+) ===/.exec(prompt)?.[1];
const out = (doc) => console.log("<<<ARTIFACT\\n" + doc + "\\nARTIFACT>>>");
if (skill === "assessment-analysis") { out(assessment); process.exit(0); }
out("# Requirement: retry\\n\\n## Acceptance Criteria\\n1. a failing send is retried 3 times\\n2. a permanent failure returns false\\n\\n## Open Questions\\nNone.\\n");
`);
const cfgPath = join(dir, "config.json");
process.env.SDLC_CONFIG = cfgPath;
const LOW = '{"difficulty":"low","risk":"low","suggested_tier":"small"}';
const MEDIUM = '{"difficulty":"medium","risk":"low","suggested_tier":"small"}';
const HIGH_RISK = '{"difficulty":"low","risk":"high","suggested_tier":"small"}';
const projects: Record<string, Record<string, unknown>> = {};
const writeCfg = (assessment: string) => writeFileSync(cfgPath, JSON.stringify({
  default_platform: "fake", require_model: false, projects,
  platforms: { fake: { command: process.execPath, args: [fake, "{prompt_file}", assessment], prompt_via: "file" } },
}));
let n = 0;
function newRepo(routing: string | null, assessment = LOW): string {
  const repo = join(dir, `repo${++n}`);
  mkdirSync(repo);
  const g = (...a: string[]) => execFileSync("git", a, { cwd: repo, encoding: "utf8" });
  g("init", "-q"); g("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init");
  projects[repo] = routing ? { routing } : {};
  writeCfg(assessment);
  return repo;
}

const { Workflow } = await import("../plugins/sdlc/workflow/service.js");
const { chooseRoute } = await import("../plugins/sdlc/workflow/router.js");
const { loadPolicy, updatePolicy } = await import("../plugins/sdlc/workflow/policy.js");
const { createEngine, assessTask } = await import("../plugins/sdlc/engine/wire.js");
const { getDispatch } = await import("../plugins/sdlc/dispatch/runner.js");
const { dispatchesSince } = await import("../plugins/sdlc/stores/dispatch-store.js");

updatePolicy({ requires_human_approval: [
  { stage: "plan", when: "risky", auto_approve_after_hours: null },
  { stage: "verification", when: "always", auto_approve_after_hours: null },
] });
const wf = new Workflow();
const engine = createEngine(wf);
const calm: { files_affected: number; reversible: boolean; breaking: boolean; has_precedent: boolean; requirement_clarity: "high" | "low" } = { files_affected: 1, reversible: true, breaking: false, has_precedent: true, requirement_clarity: "high" };
const task = (repo: string, flags = calm, description = "Retry a failed send 3 times") => wf.createTask({ project_root: repo, title: "Retry webhooks", description, source: "adhoc", flags });

const routes = loadPolicy().routes;
const base = { kind: "feature" as const, status: "assessed" as const, assessment: { difficulty: "low" as const, risk: "low" as const, suggested_tier: "small" as const }, flags: calm, retried_after_test_failure: false, routes, triage: loadPolicy().triage };

test("the default policy has the four routes", () => {
  assert.deepEqual(Object.keys(routes).sort(), ["answer", "direct", "full", "light"]);
  assert.deepEqual(routes.full.stages, loadPolicy().heavy_pipeline);
  assert.deepEqual(routes.direct.stages, []);
  assert.equal(routes.answer.dispatch, "analysis");
});

test("the router picks a route from the assessment", () => {
  assert.deepEqual(chooseRoute(base), { route: "direct", tier: "small", reasons: ["assessed low difficulty and low risk"] });
  const light = chooseRoute({ ...base, assessment: { difficulty: "medium", risk: "low", suggested_tier: "small" } });
  assert.equal(light.route, "light");
  assert.equal(light.tier, "medium");
  assert.equal(chooseRoute({ ...base, assessment: { difficulty: "low", risk: "low", suggested_tier: "large" } }).tier, "large");
  assert.equal(chooseRoute({ ...base, assessment: { difficulty: "low", risk: "high", suggested_tier: "small" } }).route, "full");
  assert.equal(chooseRoute({ ...base, kind: "investigation" }).route, "answer");
  assert.equal(chooseRoute({ ...base, flags: { ...calm, requirement_clarity: "low" as const } }).route, "full");
  assert.equal(chooseRoute({ ...base, flags: { ...calm, files_affected: 9 }, }).route, "direct");
  assert.equal(chooseRoute({ ...base, flags: { ...calm, computed: { files_affected: 9, has_precedent: true } } }).route, "full");
});

test("every floor forces the full route on the large tier, even when the assessment says small", () => {
  for (const [name, patch] of [
    ["breaking", { flags: { ...calm, breaking: true } }],
    ["not reversible", { flags: { ...calm, reversible: false } }],
    ["a test failed on an earlier try", { retried_after_test_failure: true }],
    ["assessment missing", { status: "none" as const }],
    ["assessment not finished", { status: "pending" as const }],
    ["assessment unparsed", { status: "unparsed" as const }],
    ["assessment failed", { status: "failed" as const }],
  ] as const) {
    const r = chooseRoute({ ...base, ...patch, kind: "investigation" });
    assert.equal(r.route, "full", name);
    assert.equal(r.tier, "large", name);
    assert.ok(r.reasons.includes(name), `${name}: ${r.reasons.join("; ")}`);
  }
});

test("the policy refuses a route that names an unknown stage, has the wrong name or cannot reach its end", () => {
  assert.throws(() => updatePolicy({ routes: { light: { stages: ["nope"], tier: "small", dispatch: "coding" } } }), /unknown stage 'nope'/);
  assert.throws(() => updatePolicy({ routes: { invented: { stages: [], tier: "small", dispatch: "coding" } } }), /invented|Unrecognized/);
  assert.throws(() => updatePolicy({ routes: { light: { stages: ["plan", "requirement"], tier: "small", dispatch: "coding" } } }), /light.*plan.*requirement/);
  assert.throws(() => updatePolicy({ routes: { answer: { stages: ["plan"], tier: "small", dispatch: "analysis" } } }), /answer.*terminal/);
  assert.throws(() => updatePolicy({ routes: { direct: { stages: [], tier: "huge", dispatch: "coding" } } }), /tier|huge/);
  assert.equal(loadPolicy().routes.light.stages.join(","), "requirement,plan");
});

test("with routing at its default a task keeps today's route: heavy is full, light is direct, and the reasons are recorded", () => {
  const heavy = wf.getTask(task(newRepo(null), { ...calm, breaking: true }).task_id);
  assert.equal(heavy.route, "full");
  assert.equal(heavy.stage, "requirement");
  assert.deepEqual(heavy.route_reasons, ["breaking"]);
  const light = wf.getTask(task(newRepo(null)).task_id);
  assert.equal(light.route, "direct");
  assert.equal(light.stage, "implementation");
});

test("with routing at its default a light task that the assessment measures as big goes to the full route, through advance and through assess_task", async () => {
  const BIG = '{"difficulty":"low","risk":"low","suggested_tier":"small","files_affected":11,"has_precedent":false}';
  const a = task(newRepo(null, BIG));
  await engine.step(a.task_id);
  await settle(a.task_id);
  const step = await engine.step(a.task_id, { wait_seconds: 30 });
  assert.equal(step.outcome, "dispatched", step.detail);
  assert.equal(wf.getTask(a.task_id).stage, "requirement");
  const b = task(newRepo(null, BIG));
  assert.equal((await assessTask(wf, b.task_id)).status, "pending");
  await settle(b.task_id);
  const done = await assessTask(wf, b.task_id);
  assert.equal(done.route, "full");
  assert.equal(done.stage, "requirement");
});

test("routing=full sends every task to the full route", () => {
  const t = wf.getTask(task(newRepo("full")).task_id);
  assert.equal(t.route, "full");
  assert.equal(t.stage, "requirement");
  assert.match(t.route_reasons.join(" "), /routing is set to full/);
});

async function settle(task_id: string) {
  for (const m of dispatchesSince("", [task_id])) for (let i = 0; i < 150 && getDispatch(m.dispatch_id).status === "in-flight"; i++) await new Promise((r) => setTimeout(r, 100));
}

test("routing=assessment places a clean small task on the direct route before any session", async () => {
  const t = task(newRepo("assessment", LOW), { ...calm, requirement_clarity: "low" as const });
  assert.equal(wf.getTask(t.task_id).route, "full");
  await engine.step(t.task_id);
  await settle(t.task_id);
  const step = await engine.step(t.task_id, { wait_seconds: 30 });
  const after = wf.getTask(t.task_id);
  assert.equal(after.route, "full", "low clarity keeps the full route");
  assert.equal(step.outcome, "dispatched", step.detail);

  const t2 = task(newRepo("assessment", LOW));
  await engine.step(t2.task_id);
  await settle(t2.task_id);
  const s2 = await engine.step(t2.task_id, { wait_seconds: 30 });
  const direct = wf.getTask(t2.task_id);
  assert.equal(direct.route, "direct");
  assert.equal(direct.stage, "implementation");
  assert.match(direct.route_reasons.join(" "), /assessed low difficulty and low risk/);
  assert.equal(s2.stage_before, "implementation");
});

test("the light route runs requirement and plan in order and skips design", async () => {
  const t = task(newRepo("assessment", MEDIUM), { ...calm, requirement_clarity: "high" as const });
  assert.equal(wf.getTask(t.task_id).route, "direct");
  const first = await engine.step(t.task_id);
  await settle(t.task_id);
  const second = await engine.step(t.task_id, { wait_seconds: 30 });
  assert.equal(wf.getTask(t.task_id).route, "light");
  assert.equal(second.stage_before, "requirement");
  assert.equal(second.outcome, "dispatched", second.detail);
  await settle(t.task_id);
  const recorded = await engine.step(t.task_id, { wait_seconds: 30 });
  assert.equal(recorded.outcome, "recorded", recorded.detail);
  assert.equal(recorded.next?.kind, "transition");
  assert.equal((recorded.next as { target: string }).target, "plan");
  assert.equal(first.outcome, "waiting");
});

test("a stage outside the route is refused", async () => {
  const t = task(newRepo("assessment", MEDIUM));
  await engine.step(t.task_id);
  await settle(t.task_id);
  await engine.step(t.task_id, { wait_seconds: 30 });
  await settle(t.task_id);
  await engine.step(t.task_id, { wait_seconds: 30 });
  const refusal = wf.validTransitions(t.task_id).find((x) => x.stage === "design");
  assert.ok(refusal && !refusal.allowed);
  assert.match((refusal as { blocked_by: string }).blocked_by, /route 'light' has no 'design' stage/);
});

test("the answer route stops at the document: no code stage, and the human closes it", async () => {
  const t = task(newRepo("assessment", LOW), calm, "Kind: investigation\nWhy does the export drop rows?");
  await engine.step(t.task_id);
  await settle(t.task_id);
  const start = await engine.step(t.task_id, { wait_seconds: 30 });
  assert.equal(wf.getTask(t.task_id).route, "answer");
  assert.equal(start.stage_before, "requirement");
  await settle(t.task_id);
  const recorded = await engine.step(t.task_id, { wait_seconds: 30 });
  assert.equal(recorded.outcome, "recorded", recorded.detail);
  assert.equal(recorded.next?.kind, "needs_judgment");
  const to = (s: string) => wf.validTransitions(t.task_id).find((x) => x.stage === s);
  assert.equal(to("implementation")?.allowed, false);
  assert.equal(to("done")?.allowed, true);
});

test("a risky task goes to the full route although the assessment says low", async () => {
  const t = task(newRepo("assessment", LOW), { ...calm, breaking: true });
  await engine.step(t.task_id);
  await settle(t.task_id);
  await engine.step(t.task_id, { wait_seconds: 30 });
  const after = wf.getTask(t.task_id);
  assert.equal(after.route, "full");
  assert.equal(after.stage, "requirement");
});

test("a high-risk assessment sends a task to the full route", async () => {
  const t = task(newRepo("assessment", HIGH_RISK));
  await engine.step(t.task_id);
  await settle(t.task_id);
  await engine.step(t.task_id, { wait_seconds: 30 });
  const after = wf.getTask(t.task_id);
  assert.equal(after.route, "full");
  assert.equal(after.stage, "requirement");
});

test("a task that already has work is never re-routed", async () => {
  const t = task(newRepo("assessment", LOW), { ...calm, breaking: true });
  await engine.step(t.task_id);
  await settle(t.task_id);
  const s = await engine.step(t.task_id, { wait_seconds: 30 });
  assert.equal(s.outcome, "dispatched", s.detail);
  assert.equal(wf.routeTask(t.task_id, { status: "assessed", assessment: { difficulty: "low", risk: "low", suggested_tier: "small" } }), null);
  assert.equal(wf.getTask(t.task_id).route, "full");
});
