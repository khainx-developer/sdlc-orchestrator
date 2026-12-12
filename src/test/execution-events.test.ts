import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { EventBus, type ExecutionEvent } from "../ai-factory-core/events/bus.js";

const dir = mkdtempSync(join(tmpdir(), "sdlc-ev-"));
process.env.SDLC_DATA_DIR = dir;
const fake = join(dir, "fake-ai.mjs");
writeFileSync(fake, `console.log("<<<ARTIFACT\\n# Requirement: x\\nARTIFACT>>>");`);
const cfgPath = join(dir, "config.json");
const repo = join(dir, "repo");
const marker = join(dir, "hook-ran.txt");
const hookScript = (name: string, body: string) => { const f = join(dir, `${name}.cjs`); writeFileSync(f, body); return `"${process.execPath}" "${f}"`; };
const writeCfg = (hooks: object[] = []) => writeFileSync(cfgPath, JSON.stringify({
  default_platform: "fake", require_model: false, platforms: { fake: { command: process.execPath, args: [fake], prompt_via: "stdin" } }, hooks,
}));
process.env.SDLC_CONFIG = cfgPath;
writeCfg();
mkdirSync(repo);
execFileSync("git", ["init", "-q"], { cwd: repo });
execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init"], { cwd: repo });
const { startAgentDispatch, getDispatch, cancelDispatch } = await import("../plugins/sdlc/dispatch/runner.js");
const { executionEvents } = await import("../ai-factory-core/events/bus.js");

const ev = (name: ExecutionEvent["name"]): ExecutionEvent => ({ name, worker: { platform: "p" }, metadata: {} });
const go = (task: string) => startAgentDispatch({ kind: "analysis", task_id: task, platformId: "fake", req: { projectRoot: repo, extraReadRoots: [], prompt: "p" } });
async function wait(id: string) {
  for (let i = 0; i < 100; i++) { const m = getDispatch(id); if (m.status !== "in-flight") return m; await new Promise((r) => setTimeout(r, 100)); }
  throw new Error("dispatch never finished");
}

test("a bus calls handlers in order; only a queued handler can refuse; others never break the publisher", () => {
  const bus = new EventBus();
  const seen: string[] = [];
  const off = bus.subscribe("*", (e) => seen.push(e.name));
  bus.subscribe("execution.started", () => { throw new Error("observer bug"); });
  bus.publish(ev("execution.queued"));
  assert.doesNotThrow(() => bus.publish(ev("execution.started")));
  bus.publish(ev("execution.completed"));
  off();
  bus.publish(ev("execution.failed"));
  assert.deepEqual(seen, ["execution.queued", "execution.started", "execution.completed"]);
  bus.subscribe("execution.queued", () => { throw new Error("no"); });
  assert.throws(() => bus.publish(ev("execution.queued")), /no/);
});

test("a dispatch publishes queued, started, then completed with its status and exit code", async () => {
  const seen: ExecutionEvent[] = [];
  const off = executionEvents.subscribe("*", (e) => { if (e.metadata.task_id === "T-ev") seen.push(e); });
  const m = await wait((await go("T-ev")).dispatch_id);
  off();
  assert.equal(m.status, "completed");
  assert.deepEqual(seen.map((e) => e.name), ["execution.queued", "execution.started", "execution.completed"]);
  assert.equal(seen[0].executionId, undefined);
  assert.equal(seen[1].executionId, m.dispatch_id);
  assert.equal(seen[2].status, "completed");
  assert.equal(seen[2].exitCode, 0);
});

test("a pre_dispatch hook still refuses a dispatch before a session starts; post_dispatch hooks still fire after", async () => {
  writeCfg([{ name: "deny", event: "pre_dispatch", command: hookScript("deny", `console.log("lint red");process.exit(1)`) }]);
  const seen: string[] = [];
  const off = executionEvents.subscribe("*", (e) => { if (e.metadata.task_id === "T-hook") seen.push(e.name); });
  await assert.rejects(go("T-hook"), /hook 'deny' \(pre_dispatch\) refused this step with exit code 1: lint red/);
  assert.ok(!seen.includes("execution.started"), "refused before any session started");

  writeCfg([{ name: "after", event: "post_dispatch", command: hookScript("after", `require("fs").writeFileSync(${JSON.stringify(marker)}, process.env.SDLC_STATUS + ":" + process.env.SDLC_STAGE)`) }]);
  const m = await wait((await go("T-hook")).dispatch_id);
  off();
  for (let i = 0; i < 50 && !existsSync(marker); i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal(m.status, "completed");
  assert.equal(readFileSync(marker, "utf8"), "completed:analysis");
});

test("cancelling a running dispatch publishes cancelled", async () => {
  writeCfg();
  const seen: string[] = [];
  const off = executionEvents.subscribe("execution.cancelled", (e) => { if (e.metadata.task_id === "T-cancel") seen.push(e.name); });
  const m = await go("T-cancel");
  cancelDispatch(m.dispatch_id);
  await wait(m.dispatch_id);
  off();
  assert.deepEqual(seen, ["execution.cancelled"]);
});
