import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { summarizeUsage, assertWithinCostLimit, CostLimitError, executionUsage, type UsageEntry } from "../ai-factory-core/usage/usage.js";
import { rotatedOrder } from "../ai-factory-core/groups/rotation.js";

const dir = mkdtempSync(join(tmpdir(), "sdlc-cu-"));
process.env.SDLC_DATA_DIR = dir;
const fake = join(dir, "fake-ai.mjs");
writeFileSync(fake, `console.log("<<<ARTIFACT\\n# Requirement: x\\nARTIFACT>>>");`);
const cfgPath = join(dir, "config.json");
writeFileSync(cfgPath, JSON.stringify({ default_platform: "fake", require_model: false, platforms: { fake: { command: process.execPath, args: [fake], prompt_via: "stdin" } } }));
process.env.SDLC_CONFIG = cfgPath;
const repo = join(dir, "repo");
mkdirSync(repo);
execFileSync("git", ["init", "-q"], { cwd: repo });
execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init"], { cwd: repo });
const { startAgentDispatch } = await import("../plugins/sdlc/dispatch/runner.js");
const { dispatchDir, metaFile } = await import("../plugins/sdlc/stores/dispatch-store.js");

const entry = (tags: Record<string, string>, cost?: number, at = 1000): UsageEntry => ({
  at, duration_ms: 10, tags, usage: { source: "reported", input_tokens: 5, output_tokens: 5, ...(cost === undefined ? {} : { cost_usd: cost }) },
});

test("usage sums by any tag, filters by tag and by time", () => {
  const rows = [entry({ owner: "a", kind: "x" }, 1, 1000), entry({ owner: "a", kind: "y" }, 2, 2000), entry({ owner: "b", kind: "x" }, 4, 3000)];
  const all = summarizeUsage(rows, { groupBy: ["owner"] });
  assert.equal(all.total.cost_usd, 7);
  assert.equal(all.groups.owner.a.dispatches, 2);
  assert.equal(summarizeUsage(rows, { match: { owner: "a" } }).total.cost_usd, 3);
  assert.equal(summarizeUsage(rows, { sinceMs: 1500 }).total.dispatches, 2);
});

test("an estimate is a lower bound from characters; a reported figure wins", () => {
  assert.deepEqual(executionUsage(null, 40, 8), { source: "estimated", input_tokens: 10, output_tokens: 2 });
  assert.equal(executionUsage({ input_tokens: 1, output_tokens: 2, cost_usd: 3 }, 40, 8).source, "reported");
});

test("a request whose scope has used its cost limit is refused; below it, or with no limit, it passes", () => {
  const rows = [entry({ owner: "a" }, 0.6), entry({ owner: "a" }, 0.5), entry({ owner: "b" }, 9)];
  assert.throws(() => assertWithinCostLimit({ maxCostUsd: 1, scope: { owner: "a" } }, rows), CostLimitError);
  assert.doesNotThrow(() => assertWithinCostLimit({ maxCostUsd: 2, scope: { owner: "a" } }, rows));
  assert.doesNotThrow(() => assertWithinCostLimit({ scope: { owner: "a" } }, rows));
  assert.doesNotThrow(() => assertWithinCostLimit({ maxCostUsd: 1, scope: { owner: "c" } }, rows));
});

test("rotating order starts one member later each call; other strategies keep the order", () => {
  assert.deepEqual([0, 1, 2].map(() => rotatedOrder("g", "rotate", ["a", "b", "c"])[0]), ["a", "b", "c"]);
  assert.deepEqual(rotatedOrder("h", "fallback", ["a", "b"]), ["a", "b"]);
});

test("a dispatch request over its cost limit is refused before a session starts, and override_budget lets it through", async () => {
  mkdirSync(dispatchDir("d_c0570001"), { recursive: true });
  writeFileSync(metaFile("d_c0570001"), JSON.stringify({
    dispatch_id: "d_c0570001", kind: "analysis", task_id: "T-limit", platform: "claude", project_root: repo, status: "completed",
    started_at: new Date().toISOString(), finished_at: new Date().toISOString(), usage: { source: "reported", input_tokens: 1, output_tokens: 1, cost_usd: 1.5 },
  }));
  const go = (task: string, extra: object = {}) => startAgentDispatch({ kind: "analysis", task_id: task, platformId: "fake", req: { projectRoot: repo, extraReadRoots: [], prompt: "p", maxCostUsd: 1 }, ...extra });
  await assert.rejects(go("T-limit"), /cost limit reached/);
  assert.ok((await go("T-limit", { overrideBudget: true })).dispatch_id);
  assert.ok((await go("T-fresh")).dispatch_id);
});
