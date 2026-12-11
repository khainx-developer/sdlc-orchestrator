import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.SDLC_DATA_DIR = mkdtempSync(join(tmpdir(), "sdlc-wiz-"));
const { setup } = await import("../cli/commands/setup.js");
const { projectConfig, featureState, ciRequiredChecks } = await import("../config/config.js");

const cfgFile = join(process.env.SDLC_DATA_DIR!, "config.json");
const resetConfig = () => writeFileSync(cfgFile, JSON.stringify({ default_platform: "claude", platforms: {}, projects: {} }));
const repo = () => {
  const d = mkdtempSync(join(tmpdir(), "wiz-repo-"));
  mkdirSync(join(d, ".git"));
  writeFileSync(join(d, "package.json"), JSON.stringify({ scripts: { test: "node --test" } }));
  return d.replaceAll("\\", "/");
};

function scripted(answers: string[]) {
  const asked: string[] = [];
  const next = (q: string) => { asked.push(q); if (!answers.length) throw new Error(`no answer left for: ${q}`); return answers.shift()!; };
  return {
    asked,
    left: () => answers.length,
    prompt: {
      ask: async (q: string, def?: string) => next(q) || def || "",
      confirm: async (q: string, def: boolean) => { const a = next(q); return a === "" ? def : a === "y"; },
      choose: async (q: string, opts: { value: string }[], def?: string) => { const a = next(q); return a === "" ? (def ?? opts[0].value) : a; },
      close() {},
    },
  };
}
const okGh = (required: string[]) => async (args: string[]) => {
  const line = args.join(" ");
  if (line.startsWith("repo view")) return { ok: true, stdout: JSON.stringify({ nameWithOwner: "a/b", defaultBranchRef: { name: "main" } }), stderr: "" };
  if (line.includes("/protection/")) return { ok: true, stdout: JSON.stringify({ contexts: required }), stderr: "" };
  return { ok: true, stdout: "[]", stderr: "" };
};
const logs = () => { const out: string[] = []; return { out, log: (s: string) => out.push(s) }; };

test("a full run asks plain questions, shows the plan, and writes everything only after the user confirms", async () => {
  resetConfig();
  const r = repo();
  const s = scripted([
    "n",                               // default model groups: not now
    "cursor",                          // platform for the repo (the default is claude)
    "y",                               // customize some roles
    "", "", "", "", "copilot", "gpt-6-luna", "", "", "", "", // triage, analysis, coding (copilot + model), test, review
    "github",                          // ticket source
    "y",                               // use the detected test command
    "y", "fail", "n", "",            // tests first, scope check, worktree, static analysis
    "y", "y", "y",                     // ci gate, read from GitHub, save the names
    "y", "alice,bob",                  // pr feedback, authors
    "n",                               // database structure
    "y",                               // apply
    "skip",                            // do not install the agent
  ]);
  const l = logs();
  const res = await setup(["--repo", r], { prompt: s.prompt, gh: okGh(["build", "SonarCloud Code Analysis"]), log: l.log });
  assert.equal(res.cancelled, false);
  assert.equal(s.left(), 0, "every answer was used, so the questions were the ones expected");
  const p = projectConfig(r)!;
  assert.deepEqual(p.coding, { platform: "copilot", model: "gpt-6-luna" });
  assert.equal(p.platform, "cursor", "the repo-wide platform is written when it differs from the default");
  assert.equal(p.model, undefined);
  assert.equal(p.test_command, "npm test");
  assert.equal(p.tests_first, true);
  assert.equal(p.scope_check, "fail");
  assert.equal(p.ticket_source, "github");
  assert.deepEqual(ciRequiredChecks(r), ["build", "SonarCloud Code Analysis"]);
  assert.deepEqual(p.pr_feedback_authors, ["alice", "bob"]);
  assert.equal(featureState(r, "ci_gate").on, true);
  assert.equal(featureState(r, "pr_feedback").on, true);
  const text = l.out.join("\n");
  assert.match(text, /Nothing is written until the end/);
  assert.match(text, /These \d+ change\(s\) will be written/);
  assert.match(text, /scope_check\s+warn \(default\)\s+->\s+fail/);
  assert.match(text, /ticket_source\s+jira \(default\)\s+->\s+github/);
});

test("saying no at the confirmation writes nothing, not even the repo registration", async () => {
  resetConfig();
  const r = repo();
  const s = scripted(["n", "", "n", "", "y", "", "", "", "", "n", "n", "n", "n"]);
  const before = readFileSync(cfgFile, "utf8");
  const res = await setup(["--repo", r], { prompt: s.prompt, log: () => {} });
  assert.equal(res.cancelled, true);
  assert.equal(s.left(), 0);
  assert.equal(readFileSync(cfgFile, "utf8"), before);
});

test("answers that match what is already set give no changes, and a missing gh falls back to typed check names", async () => {
  resetConfig();
  const r = repo();
  const missing = async () => ({ ok: false, stdout: "", stderr: "the GitHub CLI (gh) is not installed or not on PATH", missing: true });
  const s = scripted(["n", "", "n", "", "y", "n", "warn", "n", "", "y", "y", "build, test", "n", "n", "y", "skip"]);
  const l = logs();
  await setup(["--repo", r], { prompt: s.prompt, gh: missing, log: l.log });
  assert.deepEqual(ciRequiredChecks(r), ["build", "test"]);
  assert.match(l.out.join("\n"), /GitHub CLI \(gh\) is not installed/);
  assert.equal(featureState(r, "pr_feedback").on, false);
  const s2 = scripted(["n", "", "n", "", "", "n", "warn", "n", "", "y", "n", "", "n", "n", "skip"]);
  const l2 = logs();
  const res = await setup(["--repo", r], { prompt: s2.prompt, gh: missing, log: l2.log });
  assert.match(l2.out.join("\n"), /Nothing to change/);
  assert.equal(res.applied, 0);
});

test("a path that is not a folder stops at once, and a folder without .git asks before going on", async () => {
  resetConfig();
  assert.equal((await setup(["--repo", join(tmpdir(), "does-not-exist-xyz")], { prompt: scripted([]).prompt, log: () => {} })).cancelled, true);
  const d = mkdtempSync(join(tmpdir(), "nogit-"));
  const s = scripted(["n"]);
  assert.equal((await setup(["--repo", d], { prompt: s.prompt, log: () => {} })).cancelled, true);
  assert.match(s.asked[0], /no \.git/);
});

test("the wizard can run the installer for a chosen chat tool, after a confirmation", async () => {
  resetConfig();
  const r = repo();
  let ran: string[] = [];
  const s = scripted(["n", "", "n", "", "y", "", "", "", "", "n", "n", "n", "y", "cursor", "y"]);
  await setup(["--repo", r], { prompt: s.prompt, log: () => {}, runCli: (a) => { ran = a; return 0; } });
  assert.equal(s.left(), 0);
  assert.deepEqual(ran, ["install", "--target", "cursor", "--repo", r]);
});

test("the wizard customizes only the roles you pick; the rest stay on the default and nothing repo-wide is written", async () => {
  resetConfig();
  const r = repo();
  const s = scripted([
    "n",                               // default model groups: not now
    "",                                // platform for the repo: keep
    "y",                               // customize some roles
    "", "",                            // triage: default platform, no model
    "claude", "strong",                // analysis
    "", "cheap",                       // coding: default platform, cheap model
    "", "", "", "",                    // test, review: untouched
    "",                                // ticket source: keep
    "y",                               // detected test command
    "", "", "", "",                    // coding checks: defaults, static analysis
    "n", "n", "n",                     // ci gate, pr feedback, database structure
    "y", "skip",                       // apply, no install
  ]);
  const l = logs();
  await setup(["--repo", r], { prompt: s.prompt, log: l.log });
  assert.equal(s.left(), 0);
  const { roleModels, rolePlatform } = await import("../config/config.js");
  const m = roleModels(r);
  assert.deepEqual([m.analysis, m.coding], [{ model: "strong", from: "role (repo)" }, { model: "cheap", from: "role (repo)" }]);
  assert.deepEqual([m.triage.model, m.test.model, m.review.model], [null, null, null]);
  assert.equal(rolePlatform(r, "analysis"), "claude");
  assert.equal(rolePlatform(r, "triage"), undefined, "a role left alone has no platform of its own: the default applies");
  assert.match(l.out.join("\n"), /analysis model\s+\(not set\)\s+->\s+strong/);
});

test("answering default clears a customized role, so it inherits the default again", async () => {
  resetConfig();
  const r = repo();
  const { updateSetting } = await import("../config/config-edit.js");
  const { rolePlatform } = await import("../config/config.js");
  const { addProject } = await import("../config/config-edit.js");
  addProject(r);
  updateSetting(r, "analysis.platform", "claude");
  updateSetting(r, "analysis.model", "strong");
  const s = scripted([
    "n",                               // default model groups: not now
    "",                                // platform for the repo: keep
    "y",
    "", "",                            // triage
    "default", "default",              // analysis: back to the default platform, model cleared
    "", "", "", "", "", "",            // coding, test, review
    "",                                // ticket source: keep
    "y", "", "", "", "", "n", "n", "n", "y", "skip",
  ]);
  await setup(["--repo", r], { prompt: s.prompt, log: () => {} });
  assert.equal(s.left(), 0);
  assert.equal(projectConfig(r)!.analysis, undefined, "an emptied role is removed");
  assert.equal(rolePlatform(r, "analysis"), undefined);
});

test("the wizard stores a static analysis command and names the detected dependency audit", async () => {
  resetConfig();
  const r = repo();
  writeFileSync(join(r, "package-lock.json"), "{}");
  const s = scripted(["n", "", "n", "", "y", "", "", "", "semgrep --config auto --error", "n", "n", "n", "y", "skip"]);
  const l = logs();
  await setup(["--repo", r], { prompt: s.prompt, log: l.log });
  assert.equal(s.left(), 0);
  assert.equal(projectConfig(r)!.static_analysis_command, "semgrep --config auto --error");
  assert.match(l.out.join("\n"), /dependency audit 'npm audit --audit-level=high' runs/);
});

test("a new setup offers default model groups for the platforms found, writes them with the roles and require_model, and skips the repo platform question", async () => {
  resetConfig();
  const r = repo();
  const s = scripted([
    "y",                                                   // set up default model groups
    "", "", "", "", "",                                    // triage, analysis, coding, test, review: take the suggestion
    "n",                                                   // customize roles for this repo: no
    "",                                                    // ticket source: keep
    "y", "", "", "", "", "n", "n", "n", "y", "skip",       // test command, checks, ci, pr feedback, db, apply, no install
  ]);
  const l = logs();
  await setup(["--repo", r], { prompt: s.prompt, log: l.log, detect: (id) => id === "claude" || id === "cursor" });
  assert.equal(s.left(), 0);
  const { loadConfig, roleGroup, requireModel } = await import("../config/config.js");
  const cfg = loadConfig();
  assert.deepEqual(Object.keys(cfg.model_groups!), ["triage", "analysis", "coding", "test", "review"]);
  assert.deepEqual(cfg.model_groups!.triage, [{ platform: "claude", model: "claude-haiku-5-5" }, { platform: "cursor", model: "claude-haiku-5-5" }]);
  assert.equal(roleGroup(r, "triage")?.name, "triage");
  assert.equal(roleGroup(r, "review")?.name, "review");
  assert.equal(requireModel(r), true, "required by default");
  assert.equal(projectConfig(r)!.platform, undefined, "no repo-wide platform that would override the groups");
  assert.ok(!s.asked.some((q) => /Which AI platform should do the work on this repo/.test(q)));
  assert.match(l.out.join("\n"), /model group triage\s+\(none\)\s+->\s+claude:claude-haiku-5-5 -> cursor:claude-haiku-5-5|model group triage/);
});

test("default model groups: only the platforms found are suggested, a bad answer is explained and asked again, none skips a role, and declining writes nothing", async () => {
  resetConfig();
  const r = repo();
  const s = scripted([
    "y",
    "nope:x", "claude:claude-haiku-5-5",                   // triage: unknown platform, then fixed
    "none", "", "", "",                                    // analysis skipped; coding, test, review: the suggestion (claude only)
    "n", "",                                               // customize roles: no; ticket source: keep
    "y", "", "", "", "", "n", "n", "n", "y", "skip",
  ]);
  const l = logs();
  await setup(["--repo", r], { prompt: s.prompt, log: l.log, detect: (id) => id === "claude" });
  const { loadConfig } = await import("../config/config.js");
  const cfg = loadConfig();
  assert.deepEqual(Object.keys(cfg.model_groups!), ["triage", "coding", "test", "review"]);
  assert.deepEqual(cfg.model_groups!.coding, [{ platform: "claude", model: "claude-sonnet-5-5" }]);
  assert.match(l.out.join("\n"), /unknown platform 'nope'/);
  assert.equal((cfg as any).analysis, undefined);

  resetConfig();
  const s2 = scripted(["n", "", "n", "", "y", "", "", "", "", "n", "n", "n", "n"]);
  await setup(["--repo", repo()], { prompt: s2.prompt, log: () => {}, detect: () => { throw new Error("nothing is detected when the user declines"); } });
  assert.equal(loadConfig().model_groups, undefined);
});

test("a machine that already has model groups or global roles is not asked about defaults again", async () => {
  writeFileSync(cfgFile, JSON.stringify({ default_platform: "claude", model_groups: { triage: [{ platform: "claude", model: "m" }] }, triage: { model_group: "triage" }, projects: {} }));
  const s = scripted(["n", "", "y", "", "", "", "", "n", "n", "n", "n"]);
  const l = logs();
  await setup(["--repo", repo()], { prompt: s.prompt, log: l.log });
  assert.ok(!s.asked.some((q) => /default model groups/.test(q)));
  assert.ok(!s.asked.some((q) => /Which AI platform should do the work on this repo/.test(q)), "a repo platform would override the groups");
});
