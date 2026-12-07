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

/** answers in order; "" keeps the default. Questions are recorded so a test can see what was asked. */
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
    "copilot", "gpt-6-luna", "",       // platform, model, no per-role models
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
  assert.equal(p.platform, "copilot");
  assert.equal(p.model, "gpt-6-luna");
  assert.equal(p.test_command, "npm test");
  assert.equal(p.tests_first, true);
  assert.equal(p.scope_check, "fail");
  assert.deepEqual(ciRequiredChecks(r), ["build", "SonarCloud Code Analysis"]);
  assert.deepEqual(p.pr_feedback_authors, ["alice", "bob"]);
  assert.equal(featureState(r, "ci_gate").on, true);
  assert.equal(featureState(r, "pr_feedback").on, true);
  const text = l.out.join("\n");
  assert.match(text, /Nothing is written until the end/);
  assert.match(text, /These \d+ change\(s\) will be written/);
  assert.match(text, /scope_check\s+warn \(default\)\s+->\s+fail/);
});

test("saying no at the confirmation writes nothing, not even the repo registration", async () => {
  resetConfig();
  const r = repo();
  const s = scripted(["copilot", "", "", "y", "", "", "", "", "n", "n", "n", "n"]);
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
  const s = scripted(["claude", "", "", "y", "n", "warn", "n", "", "y", "y", "build, test", "n", "n", "y", "skip"]);
  const l = logs();
  await setup(["--repo", r], { prompt: s.prompt, gh: missing, log: l.log });
  assert.deepEqual(ciRequiredChecks(r), ["build", "test"]);
  assert.match(l.out.join("\n"), /GitHub CLI \(gh\) is not installed/);
  assert.equal(featureState(r, "pr_feedback").on, false);
  // run again with the same answers: the plan is empty
  const s2 = scripted(["claude", "", "", "", "n", "warn", "n", "", "y", "n", "", "n", "n", "skip"]);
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
  const s = scripted(["claude", "", "", "y", "", "", "", "", "n", "n", "n", "y", "cursor", "y"]);
  await setup(["--repo", r], { prompt: s.prompt, log: () => {}, runCli: (a) => { ran = a; return 0; } });
  assert.equal(s.left(), 0);
  assert.deepEqual(ran, ["install", "--target", "cursor", "--repo", r]);
});

test("the wizard can set a model per role; roles left alone keep the repo model, and the plan lists each change", async () => {
  resetConfig();
  const r = repo();
  const s = scripted([
    "claude", "base-model", "y",       // platform, repo model, yes to per-role models
    "", "strong", "cheap", "", "",     // triage (keep), analysis, coding, test (keep), review (keep)
    "y",                               // detected test command
    "", "", "", "",                    // coding checks: defaults, static analysis
    "n", "n", "n",                     // ci gate, pr feedback, database structure
    "y", "skip",                       // apply, no install
  ]);
  const l = logs();
  await setup(["--repo", r], { prompt: s.prompt, log: l.log });
  assert.equal(s.left(), 0);
  const { roleModels } = await import("../config/config.js");
  const m = roleModels(r);
  assert.deepEqual([m.analysis, m.coding], [{ model: "strong", from: "role (repo)" }, { model: "cheap", from: "role (repo)" }]);
  assert.deepEqual([m.triage.model, m.test.model, m.review.model], ["base-model", "base-model", "base-model"]);
  assert.match(l.out.join("\n"), /analysis model\s+\(the repo model\)\s+->\s+strong/);
});

test("the wizard stores a static analysis command and names the detected dependency audit", async () => {
  resetConfig();
  const r = repo();
  writeFileSync(join(r, "package-lock.json"), "{}");
  const s = scripted(["claude", "", "", "y", "", "", "", "semgrep --config auto --error", "n", "n", "n", "y", "skip"]);
  const l = logs();
  await setup(["--repo", r], { prompt: s.prompt, log: l.log });
  assert.equal(s.left(), 0);
  assert.equal(projectConfig(r)!.static_analysis_command, "semgrep --config auto --error");
  assert.match(l.out.join("\n"), /dependency audit 'npm audit --audit-level=high' runs/);
});
