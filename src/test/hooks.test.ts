import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.SDLC_DATA_DIR = mkdtempSync(join(tmpdir(), "sdlc-hooks-"));
const { Workflow } = await import("../plugins/sdlc/workflow/service.js");
(await import("./auto-assess.js")).autoAssessAll(Workflow);
const { checkHooks, fireHooks, hookLog, hooksFor } = await import("../plugins/sdlc/stores/hooks.js");
const { addHook, removeHook, listHooks, updateSetting, describeConfig } = await import("../config/config-edit.js");

const root = mkdtempSync(join(tmpdir(), "hooks-repo-"));
const scripts = mkdtempSync(join(tmpdir(), "hooks-scripts-"));
const light = { files_affected: 1, reversible: true, breaking: false, has_precedent: true, requirement_clarity: "high" as const };

function script(name: string, body: string): string {
  const f = join(scripts, name + ".cjs");
  writeFileSync(f, `let input="";process.stdin.on("data",d=>input+=d);process.stdin.on("end",()=>{${body}});`);
  return `node "${f}"`;
}
const rawConfig = () => JSON.parse(readFileSync(join(process.env.SDLC_DATA_DIR!, "config.json"), "utf8"));
const reset = () => { writeFileSync(join(process.env.SDLC_DATA_DIR!, "config.json"), JSON.stringify({ default_platform: "claude", platforms: {}, projects: { [root.replaceAll("\\", "/")]: {} } })); };
const until = async (f: () => boolean) => { for (let i = 0; i < 100 && !f(); i++) await new Promise((r) => setTimeout(r, 50)); };

test("a failing pre_transition hook refuses the move and nothing changes", () => {
  reset();
  addHook(root, { name: "gate", event: "pre_transition", command: script("deny", `console.log("lint is red");process.exit(3)`), stages: ["test"] });
  const wf = new Workflow();
  const t = wf.createTask({ project_root: root, title: "a", source: "adhoc", flags: light });
  assert.equal(t.stage, "implementation");
  assert.throws(() => wf.transition(t.task_id, "test", "code done"), (e: any) => /hook 'gate' \(pre_transition\) refused/.test(e.message) && /exit code 3/.test(e.message) && /lint is red/.test(e.message) && e.name !== "internal");
  assert.equal(wf.getTask(t.task_id).stage, "implementation");
  const last = hookLog(1)[0] as any;
  assert.equal(last.ok, false);
  assert.equal(last.exit_code, 3);
});

test("a passing hook lets the move through and receives the event as JSON and env", () => {
  reset();
  const out = join(scripts, "seen.json").replaceAll("\\", "/");
  addHook(root, { name: "see", event: "pre_transition", command: script("see", `require("fs").writeFileSync("${out}",JSON.stringify({input:JSON.parse(input),env:{e:process.env.SDLC_EVENT,t:process.env.SDLC_TASK_ID,to:process.env.SDLC_TO_STAGE,from:process.env.SDLC_FROM_STAGE}}))`) });
  const wf = new Workflow();
  const t = wf.createTask({ project_root: root, title: "b", source: "adhoc", flags: light });
  assert.equal(wf.transition(t.task_id, "test", "code done").stage, "test");
  const seen = JSON.parse(readFileSync(out, "utf8"));
  assert.equal(seen.input.event, "pre_transition");
  assert.equal(seen.input.task_id, t.task_id);
  assert.equal(seen.input.to_stage, "test");
  assert.deepEqual(seen.env, { e: "pre_transition", t: t.task_id, to: "test", from: "implementation" });
  assert.ok(!JSON.stringify(seen).includes("\"b\""), "the task title is not part of the payload");
});

test("stages filter: a hook for another stage does not run", () => {
  reset();
  addHook(root, { name: "only-review", event: "pre_transition", command: script("never", `process.exit(1)`), stages: ["review"] });
  const wf = new Workflow();
  const t = wf.createTask({ project_root: root, title: "c", source: "adhoc", flags: light });
  assert.equal(wf.transition(t.task_id, "test", "x").stage, "test");
});

test("observing hooks run in the background after the transition, and a failing one changes nothing", async () => {
  reset();
  const marker = join(scripts, "entered.txt").replaceAll("\\", "/");
  addHook(root, { name: "note", event: "stage_entered", command: script("note", `require("fs").appendFileSync("${marker}",process.env.SDLC_TO_STAGE+"\\n")`) });
  addHook(root, { name: "boom", event: "stage_entered", command: script("boom", `process.exit(9)`) });
  const wf = new Workflow();
  const t = wf.createTask({ project_root: root, title: "d", source: "adhoc", flags: light });
  assert.equal(wf.transition(t.task_id, "test", "x").stage, "test");
  await until(() => existsSync(marker) && (hookLog(5) as any[]).some((e) => e.name === "boom"));
  assert.equal(readFileSync(marker, "utf8").trim(), "test");
  assert.equal(wf.getTask(t.task_id).stage, "test");
});

test("task_done, needs_attention and stage_approved events fire", async () => {
  reset();
  const log = join(scripts, "events.txt").replaceAll("\\", "/");
  for (const ev of ["task_done", "needs_attention", "stage_approved"]) addHook(root, { name: ev.replace("_", "-"), event: ev, command: script(ev, `require("fs").appendFileSync("${log}",process.env.SDLC_EVENT+":"+(process.env.SDLC_STAGE||"")+"\\n")`) });
  const wf = new Workflow();
  const t = wf.createTask({ project_root: root, title: "e", source: "adhoc", flags: light });
  wf.transition(t.task_id, "test", "x");
  wf.transition(t.task_id, "review", "tests pass", true);
  wf.approve(t.task_id, "review", "me");
  wf.transition(t.task_id, "done", "ok");
  await until(() => existsSync(log) && readFileSync(log, "utf8").split("\n").filter(Boolean).length >= 3);
  const lines = readFileSync(log, "utf8").split("\n").filter(Boolean).sort();
  assert.deepEqual(lines, ["needs_attention:review", "stage_approved:review", "task_done:done"]);
});

test("a hook that times out, or cannot start, refuses a blocking event", () => {
  reset();
  addHook(root, { name: "slow", event: "pre_dispatch", command: script("slow", `setTimeout(()=>{},20000)`), timeout_seconds: 1 });
  assert.throws(() => checkHooks("pre_dispatch", { project_root: root, task_id: "t", stage: "coding" }), /hook 'slow'.*timed out after 1 s/);
  reset();
  addHook(root, { name: "missing", event: "pre_dispatch", command: "this-command-does-not-exist-xyz" });
  assert.throws(() => checkHooks("pre_dispatch", { project_root: root, task_id: "t", stage: "coding" }), /hook 'missing'/);
});

test("pre_dispatch stage filter is the dispatch kind; post_dispatch only observes", async () => {
  reset();
  addHook(root, { name: "no-e2e", event: "pre_dispatch", command: script("no", `process.exit(1)`), stages: ["e2e"] });
  assert.doesNotThrow(() => checkHooks("pre_dispatch", { project_root: root, task_id: "t", stage: "coding" }));
  assert.throws(() => checkHooks("pre_dispatch", { project_root: root, task_id: "t", stage: "e2e" }), /no-e2e/);
  addHook(root, { name: "after", event: "post_dispatch", command: script("after", `process.exit(2)`) });
  const r = await fireHooks("post_dispatch", { project_root: root, task_id: "t", stage: "coding", status: "completed" });
  assert.equal(r.length, 1);
  assert.equal(r[0].ok, false);
  assert.throws(() => checkHooks("post_dispatch", { project_root: root }), /not a blocking/);
});

test("hook output is redacted in the refusal message and the log", () => {
  reset();
  addHook(root, { name: "leaky", event: "pre_dispatch", command: script("leaky", `console.log("password=hunter2hunter2xyz");process.exit(1)`) });
  try { checkHooks("pre_dispatch", { project_root: root, task_id: "t", stage: "coding" }); assert.fail("should refuse"); }
  catch (e: any) { assert.ok(!e.message.includes("hunter2hunter2xyz")); assert.match(e.message, /REDACTED/); }
  assert.ok(!JSON.stringify(hookLog(1)).includes("hunter2hunter2xyz"));
});

test("global hooks run before a repo's own and apply to every repo", () => {
  reset();
  addHook(undefined, { name: "g", event: "pre_dispatch", command: "echo g" });
  addHook(root, { name: "r", event: "pre_dispatch", command: "echo r" });
  assert.deepEqual(hooksFor(root, "pre_dispatch").map((h) => h.name), ["g", "r"]);
  assert.deepEqual(hooksFor(join(root, "other"), "pre_dispatch").map((h) => h.name), ["g"]);
});

test("adding and removing hooks validates input and is visible to the agent read-only", () => {
  reset();
  assert.throws(() => addHook(root, { name: "x", event: "nope", command: "echo" }), /unknown/);
  assert.throws(() => addHook(root, { name: "bad name", event: "stage_entered", command: "echo" }), /name/);
  assert.throws(() => addHook(root, { name: "x", event: "stage_entered", command: "  " }), /command/);
  assert.throws(() => addHook(root, { name: "x", event: "stage_entered", command: "echo", timeout_seconds: 0 }), /timeout/);
  assert.throws(() => addHook(join(root, "unregistered"), { name: "x", event: "stage_entered", command: "echo" }), /not registered/);
  addHook(root, { name: "x", event: "stage_entered", command: "echo" });
  assert.throws(() => addHook(root, { name: "x", event: "task_done", command: "echo" }), /already exists/);
  assert.equal(listHooks(root)[0].hooks.length, 1);
  assert.equal((describeConfig(root).projects as any)[root.replaceAll("\\", "/")].hooks.length, 1);
  assert.throws(() => updateSetting(root, "hooks", "echo hi"), /cannot be set per repo/);
  assert.equal(removeHook(root, "x").removed, true);
  assert.equal(removeHook(root, "x").removed, false);
  assert.equal(rawConfig().projects[root.replaceAll("\\", "/")].hooks, undefined);
});

test("a hook never blocks cancelling a task", () => {
  reset();
  addHook(root, { name: "always-no", event: "pre_transition", command: script("no", `process.exit(1)`) });
  const wf = new Workflow();
  const t = wf.createTask({ project_root: root, title: "f", source: "adhoc", flags: light });
  assert.throws(() => wf.transition(t.task_id, "test", "x"), /always-no/);
  assert.equal(wf.transition(t.task_id, "cancelled", "no longer needed").stage, "cancelled");
});

test("a bad redact_extra pattern neither crashes a background hook nor leaks its output", async () => {
  reset();
  const cfg = rawConfig(); cfg.redact_extra = ["(unclosed"]; writeFileSync(join(process.env.SDLC_DATA_DIR!, "config.json"), JSON.stringify(cfg));
  addHook(root, { name: "chatty", event: "post_dispatch", command: script("chatty", `console.log("secret-ish text")`) });
  const r = await fireHooks("post_dispatch", { project_root: root, task_id: "t", stage: "coding" });
  assert.equal(r[0].ok, true);
  assert.match(r[0].output, /withheld/);
  addHook(root, { name: "gate", event: "pre_dispatch", command: script("g", `console.log("secret-ish text");process.exit(1)`) });
  try { checkHooks("pre_dispatch", { project_root: root, task_id: "t", stage: "coding" }); assert.fail("should refuse"); }
  catch (e: any) { assert.match(e.message, /hook 'gate'/); assert.ok(!e.message.includes("secret-ish")); }
});

test("session hooks are added by the CLI path only, validated, and never run as workflow hooks", async () => {
  reset();
  const { sessionHooksFor } = await import("../plugins/sdlc/stores/hooks.js");
  addHook(root, { name: "fmt", event: "session_post_tool", command: "npm run format", tools: ["Edit", "Write"], timeout_seconds: 20 });
  addHook(undefined, { name: "stop-check", event: "session_stop", command: "npm test" });
  addHook(root, { name: "wf", event: "task_done", command: "node notify.js" });
  assert.throws(() => addHook(root, { name: "bad1", event: "session_pre_tool", command: "x", stages: ["test"] }), /session hook takes --tool/);
  assert.throws(() => addHook(root, { name: "bad2", event: "task_done", command: "x", tools: ["Edit"] }), /only to session_pre_tool/);
  assert.throws(() => addHook(root, { name: "bad3", event: "session_stop", command: "x", tools: ["Edit"] }), /no tool to match/);
  assert.deepEqual(sessionHooksFor(root).map((h) => [h.name, h.point, h.tools ?? null, h.timeout_seconds ?? null]), [["stop-check", "stop", null, null], ["fmt", "post_tool", ["Edit", "Write"], 20]]);
  assert.deepEqual(hooksFor(root, "task_done").map((h) => h.name), ["wf"]);
  assert.deepEqual(hooksFor(root, "session_post_tool").map((h) => h.name), ["fmt"]);
  await assert.rejects(async () => checkHooks("session_pre_tool" as any, { project_root: root }), /not a blocking hook event/);
});
