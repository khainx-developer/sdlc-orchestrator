import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

const dir = mkdtempSync(join(tmpdir(), "sdlc-assess-model-"));
process.env.SDLC_DATA_DIR = dir;

const fake = join(dir, "fake-ai.mjs");
writeFileSync(fake, `console.log("<<<ARTIFACT\\n" + '{"difficulty":"low","risk":"low","suggested_tier":"small"}' + "\\nARTIFACT>>>");`);
const cfgPath = join(dir, "config.json");
process.env.SDLC_CONFIG = cfgPath;
const repo = join(dir, "repo");
mkdirSync(repo);
const g = (...a: string[]) => execFileSync("git", a, { cwd: repo, encoding: "utf8" });
g("init", "-q"); g("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init");

const writeCfg = (extra: Record<string, unknown>, project: Record<string, unknown> = {}) => writeFileSync(cfgPath, JSON.stringify({
  default_platform: "fake", require_model: false, projects: { [repo]: project },
  platforms: { fake: { command: process.execPath, args: [fake], prompt_via: "arg" } }, ...extra,
}));

const { Workflow } = await import("../plugins/sdlc/workflow/service.js");
const { ensureAssessment } = await import("../plugins/sdlc/dispatch/assessment.js");
const { getDispatch } = await import("../plugins/sdlc/dispatch/runner.js");

const wf = new Workflow();
async function assessmentModel(): Promise<string | undefined> {
  const t = wf.createTask({ project_root: repo, title: "t", source: "adhoc", flags: { files_affected: 1, reversible: true, breaking: false, has_precedent: true, requirement_clarity: "high" } });
  const s = await ensureAssessment({ task_id: t.task_id, project_root: repo, title: "t" });
  for (let i = 0; i < 100 && getDispatch(s.dispatch_id!).status === "in-flight"; i++) await new Promise((r) => setTimeout(r, 100));
  return getDispatch(s.dispatch_id!).model;
}

const groups = { small: [{ platform: "fake", model: "m-small" }] };

test("the assessment always uses the small group", async () => {
  writeCfg({ model_groups: groups });
  assert.equal(await assessmentModel(), "m-small");
});

test("a repo model is used when there is no small group", async () => {
  writeCfg({}, { model: "m-pinned" });
  assert.equal(await assessmentModel(), "m-pinned");
});
