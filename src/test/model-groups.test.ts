import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

const dir = mkdtempSync(join(tmpdir(), "sdlc-g-"));
process.env.SDLC_DATA_DIR = dir;

const fake = join(dir, "fake-ai.mjs");
writeFileSync(fake, `
import { writeFileSync } from "node:fs";
const [,, name, behaviour] = process.argv;
if (behaviour === "limit") { console.error("Error: usage limit reached for " + name); process.exit(1); }
if (behaviour === "limit-after-edit") { writeFileSync("partial.txt", "x"); console.error("rate limit exceeded"); process.exit(1); }
if (behaviour === "crash") { console.error("segmentation fault"); process.exit(2); }
const result = { success: true, summary: "ran on " + name, needs_clarification: false, question: null, pr_number: null, spec_wrong: false, spec_issue: null };
console.log("Problem Statement: ran on " + name + "\\n\`\`\`sdlc-result\\n" + JSON.stringify(result) + "\\n\`\`\`");
`);

const cfgPath = join(dir, "config.json");
const platform = (name: string, behaviour: string) => ({ command: process.execPath, args: [fake, name, behaviour], prompt_via: "arg" });
const repo = join(dir, "repo");
mkdirSync(repo);
const g = (...a: string[]) => execFileSync("git", a, { cwd: repo, encoding: "utf8" });
g("init", "-q"); g("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init");
const rootKey = repo.split("\\").join("/");

function writeCfg(platforms: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  writeFileSync(cfgPath, JSON.stringify({
    default_platform: "good", require_model: false, platforms, projects: { [rootKey]: {} },
    model_groups: { duo: [{ platform: "first", model: "m-1" }, { platform: "second", model: "m-2" }, { platform: "third" }] },
    ...extra,
  }));
}
process.env.SDLC_CONFIG = cfgPath;
writeCfg({ first: platform("first", "limit"), second: platform("second", "limit"), third: platform("third", "ok"), good: platform("good", "ok") });

const { startAgentDispatch, getDispatch } = await import("../plugins/sdlc/dispatch/runner.js");
const { readDispatchMeta, readDispatchRecord } = await import("../plugins/sdlc/stores/dispatch-store.js");
const { detectLimit } = await import("../ai-runtime-adapter/platforms/platforms.js");
const { memberPlan } = await import("../plugins/sdlc/dispatch/context.js");
const ce = await import("../config/config-edit.js");
const { roleGroup, roleGroups } = await import("../config/config.js");

async function wait(id: string) {
  for (let i = 0; i < 150; i++) { const m = getDispatch(id); if (m.status !== "in-flight") return m; await new Promise((r) => setTimeout(r, 100)); }
  throw new Error("dispatch never finished");
}

type Member = { platform: string; model?: string };
const argsFor = (kind: "analysis" | "coding", mem: Member) => ({
  kind, task_id: "t1", platformId: mem.platform, branch: kind === "coding" ? "story/g" : undefined,
  req: { projectRoot: repo, extraReadRoots: [], model: mem.model, prompt: kind === "analysis" ? "READ-ONLY analysis" : "code it" },
});
const start = (kind: "analysis" | "coding", plan: Member[]) =>
  startAgentDispatch({ ...argsFor(kind, plan[0]), alternates: plan.slice(1).map((m) => () => argsFor(kind, m)) });

test("limit detection matches limit messages and ignores ordinary errors", () => {
  assert.ok(detectLimit("", "Claude AI usage limit reached|1700000000"));
  assert.ok(detectLimit("", "Error: 429 Too Many Requests"));
  assert.ok(detectLimit("You have exceeded your monthly quota", ""));
  assert.ok(!detectLimit("tests failed: 3 assertions", "segmentation fault"));
  assert.ok(!detectLimit("", ""));
  assert.ok(detectLimit("", "out of tokens for the day", { limit_patterns: ["out of tokens"] }));
  assert.ok(!detectLimit("", "weird", { limit_patterns: ["(unclosed"] }), "a bad user pattern is ignored, not thrown");
});

test("analysis that hits a limit moves to the next group member, and the first id still resolves to the final result", async () => {
  const first = await start("analysis", [{ platform: "first", model: "m-1" }, { platform: "second", model: "m-2" }, { platform: "third" }]);
  const final = await wait(first.dispatch_id);
  assert.equal(final.status, "completed");
  assert.equal(final.platform, "third");
  assert.notEqual(final.dispatch_id, first.dispatch_id);
  assert.deepEqual(final.rotated_from?.map((r) => [r.platform, r.model]), [["first", "m-1"], ["second", "m-2"]]);
  const original = readDispatchRecord(first.dispatch_id);
  assert.equal(original.status, "failed");
  assert.equal(original.rate_limited, true);
  assert.match(original.superseded_by ?? "", /^d_[0-9a-f]{8}$/);
  assert.equal(readDispatchMeta(first.dispatch_id).dispatch_id, final.dispatch_id, "a lookup by the first id follows the chain");
});

test("every member limited: the last one fails with rate_limited and the attempts listed", async () => {
  const first = await start("analysis", [{ platform: "first" }, { platform: "second" }]);
  const final = await wait(first.dispatch_id);
  assert.equal(final.status, "failed");
  assert.equal(final.rate_limited, true);
  assert.equal(final.platform, "second");
  assert.equal(final.rotated_from?.length, 1);
  assert.equal(final.superseded_by, undefined);
});

test("an ordinary failure is not rotated", async () => {
  writeCfg({ first: platform("first", "crash"), third: platform("third", "ok"), good: platform("good", "ok") });
  const m = await wait((await start("analysis", [{ platform: "first" }, { platform: "third" }])).dispatch_id);
  assert.equal(m.status, "failed");
  assert.equal(m.platform, "first");
  assert.ok(!m.rate_limited);
  assert.ok(!m.superseded_by);
  writeCfg({ first: platform("first", "limit"), second: platform("second", "limit"), third: platform("third", "ok"), good: platform("good", "ok") });
});

test("coding that hit a limit before touching any file rotates", async () => {
  const m = await wait((await start("coding", [{ platform: "first" }, { platform: "third" }])).dispatch_id);
  assert.equal(m.status, "completed");
  assert.equal(m.platform, "third");
  assert.equal(m.rotated_from?.length, 1);
});

test("coding that hit a limit after changing files is not rotated and says why", async () => {
  writeCfg({ first: platform("first", "limit-after-edit"), third: platform("third", "ok"), good: platform("good", "ok") });
  const m = await wait((await start("coding", [{ platform: "first" }, { platform: "third" }])).dispatch_id);
  assert.equal(m.status, "failed");
  assert.equal(m.platform, "first");
  assert.equal(m.rate_limited, true);
  assert.match(m.rotation_skipped ?? "", /partial work/);
  assert.ok(!m.superseded_by);
  assert.ok(existsSync(join(repo, "partial.txt")));
});

test("a group of one, or no group, never rotates", async () => {
  const m = await wait((await start("analysis", [{ platform: "first" }])).dispatch_id);
  assert.equal(m.status, "failed");
  assert.equal(m.rate_limited, true);
  assert.ok(!m.superseded_by);
});

test("groups: define, reject bad input, use from a role, and refuse removal while in use", () => {
  writeCfg({ first: platform("first", "ok") }, { model_groups: undefined });
  assert.throws(() => ce.setModelGroup("first", ["first"]), /is a platform id/);
  assert.throws(() => ce.setModelGroup("bad name", ["first"]), /group name/);
  assert.throws(() => ce.setModelGroup("g1", []), /at least one member/);
  assert.throws(() => ce.setModelGroup("g1", ["nope:m"]), /unknown platform/);
  assert.throws(() => ce.setModelGroup("g1", ["first:a", "first:a"]), /twice/);
  const r = ce.setModelGroup("g1", ["first:a", "claude:b", "cursor"]);
  assert.deepEqual(r.members, [{ platform: "first", model: "a" }, { platform: "claude", model: "b" }, { platform: "cursor" }]);
  assert.deepEqual(Object.keys(ce.listModelGroups()), ["g1"]);

  assert.throws(() => ce.updateSetting(undefined, "coding.model_group", "missing"), /no model group named 'missing'/);
  ce.updateSetting(undefined, "coding.model_group", "g1");
  assert.equal(roleGroup(rootKey, "coding")?.name, "g1");
  assert.equal(roleGroup(rootKey, "analysis"), undefined);
  assert.deepEqual(Object.keys(roleGroups(rootKey)), ["coding"]);
  assert.throws(() => ce.removeModelGroup("g1"), /still used by: global coding/);

  ce.setModelGroup("g2", ["claude:x"]);
  ce.updateSetting(rootKey, "coding.model_group", "g2");
  assert.equal(roleGroup(rootKey, "coding")?.name, "g2", "the repo's group beats the global one");
  ce.updateSetting(rootKey, "coding.model_group", "default");
  assert.equal(roleGroup(rootKey, "coding"), undefined, "'default' on the repo turns the global group off for it");
  ce.updateSetting(rootKey, "coding.model_group", null);
  assert.equal(roleGroup(rootKey, "coding")?.name, "g1");
  ce.updateSetting(rootKey, "coding.platform", "claude");
  assert.equal(roleGroup(rootKey, "coding"), undefined, "a platform set on the repo's role beats the global group");

  ce.updateSetting(rootKey, "coding.platform", null);
  ce.updateSetting(undefined, "coding.model_group", null);
  assert.equal(ce.removeModelGroup("g1").removed, true);
  assert.equal(ce.removeModelGroup("g1").removed, false);
  assert.ok(ce.describeConfig().global.model_groups);
});

test("memberPlan uses the group unless the caller names a platform or model", () => {
  writeCfg({ first: platform("first", "ok") }, { model_groups: { duo: [{ platform: "first", model: "a" }, { platform: "claude", model: "b" }] }, analysis: { model_group: "duo" } });
  const single = () => ({ platform: "good", model: "z" });
  assert.deepEqual(memberPlan(rootKey, "analysis", {}, single).map((m) => m.platform), ["first", "claude"]);
  assert.deepEqual(memberPlan(rootKey, "analysis", { platform: "claude" }, single), [{ platform: "good", model: "z" }]);
  assert.deepEqual(memberPlan(rootKey, "analysis", { model: "x" }, single), [{ platform: "good", model: "z" }]);
  assert.deepEqual(memberPlan(rootKey, "coding", {}, single), [{ platform: "good", model: "z" }]);
  writeCfg({ first: platform("first", "ok") }, { model_groups: {}, analysis: { model_group: "duo" } });
  assert.throws(() => memberPlan(rootKey, "analysis", {}, single), /not defined/);
});

test("review group: independent members go first, a limit rotates only among independent ones", async () => {
  writeCfg({ first: platform("first", "limit"), second: platform("second", "limit"), third: platform("third", "ok"), good: platform("good", "ok") },
    { model_groups: { rv: [{ platform: "claude", model: "same" }, { platform: "first" }, { platform: "third" }] }, review: { model_group: "rv" } });
  g("checkout", "-q", "-b", "story/rv");
  writeFileSync(join(repo, "feature.js"), "export const a = 1;\n");
  g("add", "feature.js"); g("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "feature");
  const { dispatchDir, metaFile } = await import("../plugins/sdlc/stores/dispatch-store.js");
  mkdirSync(dispatchDir("d_00000abc"), { recursive: true });
  writeFileSync(metaFile("d_00000abc"), JSON.stringify({ dispatch_id: "d_00000abc", kind: "coding", task_id: "t-rv", platform: "claude", model: "same", project_root: rootKey, status: "completed", started_at: "2026-01-01T00:00:00Z", finished_at: "2026-01-01T00:01:00Z" }));
  const { startReview } = await import("../plugins/sdlc/dispatch/review-session.js");
  const r: any = await startReview({ task_id: "t-rv", project_root: rootKey, branch: "story/rv", context: "Acceptance Criteria\n- AC1: it works", skip_precheck: true });
  assert.equal(r.platform, "first", "the coder's own platform and model are not tried first");
  assert.equal(r.independent, true);
  const final = await wait(r.dispatch_id);
  assert.equal(final.platform, "third");
  assert.equal(final.status, "completed");
  assert.deepEqual(final.rotated_from?.map((x) => x.platform), ["first"]);
});

test("a dispatch records where its model came from, and says CLI default when none was set", async () => {
  writeCfg({ good: { ...platform("good", "ok") }, withmodel: { ...platform("withmodel", "ok"), model: "pm-1" } }, { model_groups: undefined });
  const named = await wait((await startAgentDispatch({ ...argsFor("analysis", { platform: "good", model: "m-x" }), modelSource: "model group 'duo'" })).dispatch_id);
  assert.equal(named.model, "m-x");
  assert.equal(named.model_source, "model group 'duo'");
  const bare = await wait((await startAgentDispatch(argsFor("analysis", { platform: "good" }))).dispatch_id);
  assert.equal(bare.model, undefined);
  assert.equal(bare.model_source, "CLI default");
  const fromPlatform = await wait((await startAgentDispatch(argsFor("analysis", { platform: "withmodel" }))).dispatch_id);
  assert.equal(fromPlatform.model, "pm-1");
  assert.equal(fromPlatform.model_source, "platforms.withmodel.model");
});

test("require_model refuses a session with no model, accepts one with a model, and can be set per repo", async () => {
  writeCfg({ good: platform("good", "ok"), withmodel: { ...platform("withmodel", "ok"), model: "pm-1" } }, { model_groups: undefined, require_model: true });
  await assert.rejects(startAgentDispatch(argsFor("analysis", { platform: "good" })), /require_model is on.*config set <role>.model_group/s);
  await wait((await startAgentDispatch(argsFor("analysis", { platform: "good", model: "m-1" }))).dispatch_id);
  await wait((await startAgentDispatch(argsFor("analysis", { platform: "withmodel" }))).dispatch_id);

  writeCfg({ good: platform("good", "ok") }, { model_groups: undefined, require_model: true });
  ce.updateSetting(rootKey, "require_model", false);
  const m = await wait((await startAgentDispatch(argsFor("analysis", { platform: "good" }))).dispatch_id);
  assert.equal(m.status, "completed", "the repo's own false beats the global true");
  ce.updateSetting(rootKey, "require_model", null);
});

test("roles_without_model lists the roles that would run on the CLI's own default", async () => {
  const { rolesWithoutModel } = await import("../config/config.js");
  writeCfg({ good: platform("good", "ok") }, { model_groups: { g: [{ platform: "good", model: "a" }] }, triage: { model_group: "g" }, coding: { model: "m" }, review: { platform: "good" } });
  assert.deepEqual(rolesWithoutModel(rootKey), ["analysis", "test", "review", "verify"]);
  writeCfg({ good: { ...platform("good", "ok"), model: "pm" } }, { default_platform: "good" });
  assert.deepEqual(rolesWithoutModel(rootKey), [], "a platform model counts as a model");
});

test("a model is required by default: with require_model unset a session with no model is refused, and false opts out", async () => {
  writeCfg({ good: platform("good", "ok") }, { model_groups: undefined, require_model: undefined });
  const { requireModel } = await import("../config/config.js");
  assert.equal(requireModel(rootKey), true);
  await assert.rejects(startAgentDispatch(argsFor("analysis", { platform: "good" })), /require_model is on/);
  writeCfg({ good: platform("good", "ok") }, { model_groups: undefined, require_model: false });
  assert.equal(requireModel(rootKey), false);
  assert.equal((await wait((await startAgentDispatch(argsFor("analysis", { platform: "good" }))).dispatch_id)).status, "completed");
});

test("rotate: each plan starts one member further along and wraps; sequence always starts at the first; one member never moves", async () => {
  const { nextGroupStart } = await import("../ai-factory-core/groups/group-cursor.js");
  assert.deepEqual([0, 1, 2, 3].map(() => nextGroupStart("cycle", 3)), [0, 1, 2, 0]);
  assert.equal(nextGroupStart("solo", 1), 0);
  assert.ok(!existsSync(join(dir, "group-cursors.json")) || !("solo" in JSON.parse(readFileSync(join(dir, "group-cursors.json"), "utf8"))), "a group of one keeps no state");

  const members = [{ platform: "first", model: "a" }, { platform: "second", model: "b" }, { platform: "third", model: "c" }];
  writeCfg({ first: platform("first", "ok") }, { model_groups: { rr: { strategy: "rotate", members }, seq: members }, analysis: { model_group: "rr" }, coding: { model_group: "seq" } });
  const single = () => ({ platform: "good", model: "z" });
  const order = (role: "analysis" | "coding") => memberPlan(rootKey, role, {}, single).map((m) => m.platform).join(">");
  assert.equal(order("analysis"), "first>second>third");
  assert.equal(order("analysis"), "second>third>first");
  assert.equal(order("analysis"), "third>first>second");
  assert.equal(order("analysis"), "first>second>third");
  assert.equal(order("coding"), "first>second>third");
  assert.equal(order("coding"), "first>second>third", "sequence is unchanged");
  assert.equal(memberPlan(rootKey, "analysis", { model: "x" }, single)[0].platform, "good", "a model named on the call skips the group and does not advance it");
  assert.equal(order("analysis"), "second>third>first");
});

test("rotate: set with strategy, listed as a rotating group, stored as an object only when it rotates", () => {
  writeCfg({ first: platform("first", "ok") }, { model_groups: undefined });
  const a = ce.setModelGroup("plain", ["claude:a", "cursor:b"]);
  const b = ce.setModelGroup("spread", ["claude:a", "cursor:b"], "rotate");
  assert.equal(a.strategy, "sequence");
  assert.equal(b.strategy, "rotate");
  const raw = JSON.parse(readFileSync(cfgPath, "utf8")).model_groups;
  assert.ok(Array.isArray(raw.plain), "a sequence group stays a plain list");
  assert.deepEqual(raw.spread, { strategy: "rotate", members: [{ platform: "claude", model: "a" }, { platform: "cursor", model: "b" }] });
  const listed = ce.listModelGroups();
  assert.equal(listed.plain.strategy, "sequence");
  assert.equal(listed.spread.strategy, "rotate");
  assert.equal(listed.spread.members.length, 2);
  assert.throws(() => ce.setModelGroup("bad", ["claude:a"], "random" as any), /strategy 'random' unknown/);
  ce.updateSetting(undefined, "triage.model_group", "spread");
  assert.equal(roleGroup(rootKey, "triage")?.strategy, "rotate");
  assert.throws(() => ce.removeModelGroup("spread"), /still used by/);
  ce.updateSetting(undefined, "triage.model_group", null);
  assert.equal(ce.removeModelGroup("spread").removed, true);
});
