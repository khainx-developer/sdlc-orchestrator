import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const dir = mkdtempSync(join(tmpdir(), "sdlc-polref-"));
const data = join(dir, "data");
mkdirSync(data, { recursive: true });
process.env.SDLC_DATA_DIR = data;
process.env.SDLC_CONFIG = join(dir, "config.json");
writeFileSync(process.env.SDLC_CONFIG, JSON.stringify({ projects: {} }));

const { loadPolicy, policyPath, refreshPolicyFile } = await import("../plugins/sdlc/workflow/policy.js");

const defaultPolicy = () => JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "..", "config", "policy.default.json"), "utf8"));

function oldInstallPolicy() {
  const old = defaultPolicy();
  old.stages = old.stages.filter((s: string) => s !== "verification" && s !== "bug-analysis");
  delete old.transitions.verification;
  delete old.transitions["bug-analysis"];
  old.requires_human_approval = old.requires_human_approval.filter((g: any) => g.stage !== "verification");
  old.autonomy = { ...old.autonomy, max_children: 3 };
  old.requires_human_approval = old.requires_human_approval.map((g: any) => (g.stage === "plan" ? { ...g, auto_approve_after_hours: 2 } : g));
  return old;
}

test("reinstall adds the missing stages and gates, keeps the user's own settings, and keeps a backup", () => {
  const before = JSON.stringify(oldInstallPolicy(), null, 2);
  writeFileSync(policyPath(), before);
  const r = refreshPolicyFile();
  assert.equal(r.changed, true);
  assert.ok(r.added.includes("stage bug-analysis"));
  assert.ok(r.added.includes("stage verification"));
  assert.ok(r.added.includes("gate verification"));
  assert.equal(readFileSync(r.backup!, "utf8"), before);
  const p = JSON.parse(readFileSync(policyPath(), "utf8"));
  assert.ok(p.stages.includes("bug-analysis"));
  assert.ok(p.stages.indexOf("verification") > p.stages.indexOf("test"));
  assert.deepEqual(p.transitions["bug-analysis"], []);
  assert.ok(p.requires_human_approval.some((g: any) => g.stage === "verification" && g.when === "always" && g.auto_approve_after_hours == null));
  assert.equal(p.autonomy.max_children, 3);
  assert.equal(p.requires_human_approval.find((g: any) => g.stage === "plan").auto_approve_after_hours, 2);
});

test("a second refresh changes nothing", () => {
  const bytes = readFileSync(policyPath(), "utf8");
  const r = refreshPolicyFile();
  assert.deepEqual(r, { changed: false, added: [] });
  assert.equal(readFileSync(policyPath(), "utf8"), bytes);
});

test("loading an old policy upgrades it in memory without rewriting the file", () => {
  writeFileSync(policyPath(), JSON.stringify(oldInstallPolicy(), null, 2));
  const bytes = readFileSync(policyPath(), "utf8");
  const p = loadPolicy();
  assert.ok(p.stages.includes("bug-analysis"));
  assert.ok(p.stages.includes("verification"));
  assert.equal(readFileSync(policyPath(), "utf8"), bytes);
});

test("a dry run reports the change and writes nothing", () => {
  writeFileSync(policyPath(), JSON.stringify(oldInstallPolicy(), null, 2));
  const bytes = readFileSync(policyPath(), "utf8");
  const r = refreshPolicyFile({ dryRun: true });
  assert.equal(r.changed, true);
  assert.equal(r.backup, undefined);
  assert.equal(readFileSync(policyPath(), "utf8"), bytes);
});

test("a result that fails validation is refused and the file is kept", () => {
  const bad = oldInstallPolicy();
  bad.requires_human_approval.push({ stage: "verification", when: "always", auto_approve_after_hours: 1 });
  writeFileSync(policyPath(), JSON.stringify(bad, null, 2));
  const bytes = readFileSync(policyPath(), "utf8");
  assert.throws(() => refreshPolicyFile(), /cannot auto-approve/);
  assert.equal(readFileSync(policyPath(), "utf8"), bytes);
});

test("a fresh data folder gets the default policy", () => {
  const fresh = mkdtempSync(join(tmpdir(), "sdlc-polref-fresh-"));
  process.env.SDLC_DATA_DIR = fresh;
  process.env.SDLC_CONFIG = join(fresh, "config.json");
  writeFileSync(process.env.SDLC_CONFIG, JSON.stringify({ projects: {} }));
  const r = refreshPolicyFile();
  assert.equal(r.changed, true);
  assert.deepEqual(JSON.parse(readFileSync(policyPath(), "utf8")).stages, defaultPolicy().stages);
});
