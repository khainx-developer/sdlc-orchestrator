import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const dir = mkdtempSync(join(tmpdir(), "sdlc-bapol-"));
const data = join(dir, "data");
mkdirSync(data, { recursive: true });
process.env.SDLC_DATA_DIR = data;
process.env.SDLC_CONFIG = join(dir, "config.json");
writeFileSync(process.env.SDLC_CONFIG, JSON.stringify({ projects: {} }));

const { Workflow } = await import("../plugins/sdlc/workflow/service.js");
(await import("./auto-assess.js")).autoAssessAll(Workflow);
const { loadPolicy, policyPath } = await import("../plugins/sdlc/workflow/policy.js");

const light = { files_affected: 1, reversible: true, breaking: false, has_precedent: true, requirement_clarity: "high" as const };
const wf = new Workflow();

const defaultPolicy = () => JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "..", "config", "policy.default.json"), "utf8"));

test("the default policy has a bug-analysis stage that no transition enters or leaves", () => {
  const p = defaultPolicy();
  assert.ok(p.stages.includes("bug-analysis"));
  assert.deepEqual(p.transitions["bug-analysis"], []);
  assert.ok(!Object.entries<string[]>(p.transitions).some(([from, tos]) => from !== "bug-analysis" && tos.includes("bug-analysis")));
});

test("migration: an old policy.json without bug-analysis gets the stage at the end; a second load changes nothing", () => {
  loadPolicy();
  const old = defaultPolicy();
  old.stages = old.stages.filter((s: string) => s !== "bug-analysis");
  delete old.transitions["bug-analysis"];
  writeFileSync(policyPath(), JSON.stringify(old, null, 2));
  const p = loadPolicy();
  assert.equal(p.stages[p.stages.length - 1], "bug-analysis");
  assert.deepEqual(p.transitions["bug-analysis"], []);
  assert.deepEqual(loadPolicy(), p);
});

test("a bug analysis is stored as an artifact of its stage; an unknown stage is still refused", () => {
  loadPolicy();
  const t = wf.createTask({ project_root: "/r", title: "orders total is wrong", source: "adhoc", flags: light, kind: "bug" });
  const rec = wf.recordArtifact(t.task_id, "bug-analysis", "# Bug Analysis: orders total\n\n## Cause\n- `src/orders.ts:10` — rounding (read)\n");
  assert.equal(rec.version, 1);
  assert.equal(wf.getArtifact(t.task_id, "bug-analysis").version, 1);
  assert.throws(() => wf.recordArtifact(t.task_id, "bug-analyses", "text"), /unknown stage 'bug-analyses'/);
});
