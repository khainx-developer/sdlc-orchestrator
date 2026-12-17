import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const W = process.platform === "win32" ? "D:/work" : "/work";

process.env.SDLC_DATA_DIR = mkdtempSync(join(tmpdir(), "sdlc-cidet-"));
const { detectCiChecks, parseProtection, parseRules, parsePrChecks, parseRepoView } = await import("../plugins/sdlc/workflow/ci-detect.js");
const { updateSetting } = await import("../config/config-edit.js");
const { ciRequiredChecks } = await import("../config/config.js");

type R = { ok: boolean; stdout: string; stderr: string; missing?: boolean };
const ok = (v: unknown): R => ({ ok: true, stdout: JSON.stringify(v), stderr: "" });
const no = (stderr: string): R => ({ ok: false, stdout: "", stderr });
const fake = (answers: { view?: R; protection?: R; rules?: R; pr?: R }) => async (args: string[]): Promise<R> => {
  const line = args.join(" ");
  if (line.startsWith("repo view")) return answers.view ?? ok({ nameWithOwner: "acme/app", defaultBranchRef: { name: "main" } });
  if (line.includes("/protection/required_status_checks")) return answers.protection ?? no("gh: Not Found (HTTP 404)");
  if (line.includes("/rules/branches/")) return answers.rules ?? ok([]);
  if (line.startsWith("pr checks")) return answers.pr ?? no("no pull request");
  throw new Error(`unexpected gh call: ${line}`);
};

test("the shapes gh returns are parsed: protection contexts and checks, ruleset rules, PR checks", () => {
  assert.deepEqual(parseProtection(JSON.stringify({ contexts: ["build", "test"], checks: [{ context: "test" }, { context: "SonarCloud Code Analysis" }] })), ["build", "test", "SonarCloud Code Analysis"]);
  assert.deepEqual(parseRules(JSON.stringify([{ type: "pull_request" }, { type: "required_status_checks", parameters: { required_status_checks: [{ context: "ci/build" }] } }])), ["ci/build"]);
  assert.deepEqual(parsePrChecks(JSON.stringify([{ name: "build", bucket: "pass" }, { name: "lint", state: "FAILURE" }])), [{ name: "build", bucket: "pass" }, { name: "lint", bucket: "FAILURE" }]);
  assert.deepEqual(parseProtection("not json"), []);
  assert.equal(parseRepoView("{}"), null);
});

test("required checks from branch protection and rulesets are merged, de-duplicated, for the default branch", async () => {
  const d = await detectCiChecks("/r", { gh: fake({ protection: ok({ contexts: ["build", "Sonar"] }), rules: ok([{ type: "required_status_checks", parameters: { required_status_checks: [{ context: "build" }, { context: "e2e" }] } }]) }) });
  assert.equal(d.slug, "acme/app");
  assert.equal(d.branch, "main");
  assert.deepEqual(d.required, ["build", "Sonar", "e2e"]);
});

test("an explicit branch is used; nothing required gives an empty list with the reason, and a PR's checks to pick from", async () => {
  let asked = "";
  const gh = async (args: string[], cwd: string) => { asked += args.join(" ") + "\n"; return fake({ pr: ok([{ name: "build", bucket: "pass" }]) })(args); };
  const d = await detectCiChecks("/r", { branch: "dev", pr: 12, gh });
  assert.match(asked, /branches\/dev\/protection/);
  assert.deepEqual(d.required, []);
  assert.ok(d.notes.some((n) => /none on 'dev'/.test(n)));
  assert.deepEqual(d.pr_checks, [{ name: "build", bucket: "pass" }]);
});

test("a branch protection read that is forbidden is reported, and the ruleset result still counts", async () => {
  const d = await detectCiChecks("/r", { gh: fake({ protection: no("gh: Resource not accessible (HTTP 403)"), rules: ok([{ type: "required_status_checks", parameters: { required_status_checks: [{ context: "ci" }] } }]) }) });
  assert.deepEqual(d.required, ["ci"]);
  assert.ok(d.notes.some((n) => /could not be read.*needs admin/.test(n)));
});

test("a missing gh and a repo gh cannot read are plain errors", async () => {
  await assert.rejects(detectCiChecks("/r", { gh: async () => ({ ok: false, stdout: "", stderr: "the GitHub CLI (gh) is not installed or not on PATH", missing: true }) }), /cli\.github\.com.*gh auth login/);
  await assert.rejects(detectCiChecks("/r", { gh: fake({ view: no("not a git repository") }) }), /Is it a GitHub repo, and are you logged in/);
});

test("the detected names are saved as ci_required_checks the way the CLI saves them", () => {
  const root = `${W}/Detect`;
  writeFileSync(join(process.env.SDLC_DATA_DIR!, "config.json"), JSON.stringify({ default_platform: "claude", platforms: {}, projects: { [root]: {} } }));
  updateSetting(root, "ci_required_checks", ["build", "SonarCloud Code Analysis"].join(","));
  assert.deepEqual(ciRequiredChecks(root), ["build", "SonarCloud Code Analysis"]);
});
