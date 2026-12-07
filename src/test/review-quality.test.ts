import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

const dir = mkdtempSync(join(tmpdir(), "sdlc-rq-"));
process.env.SDLC_DATA_DIR = dir;
const cfgPath = join(dir, "config.json");
process.env.SDLC_CONFIG = cfgPath;
const writeCfg = (extra: object = {}) => writeFileSync(cfgPath, JSON.stringify({ default_platform: "claude", platforms: { claude: {} }, ...extra }));
writeCfg();

const { extractAcceptanceCriteria, changedSymbols, relatedFiles, branchDiff, reviewInstructions } = await import("../dispatch/review.js");
const { runPrecheck, detectLintCommand, detectTypecheckCommand } = await import("../dispatch/precheck.js");
const { parseVerdict, recordReviewStarted, recordHumanDecision, reviewStats, formatStats } = await import("../stores/review-outcomes.js");
const { dispatchDir, metaFile } = await import("../stores/dispatch-store.js");
const { Workflow } = await import("../workflow/service.js");

// ---------- acceptance criteria ----------

test("criteria are read from the Acceptance Criteria list, numbered when they carry no label", () => {
  const ctx = "## Goal\nretry\n\n## Acceptance Criteria\n1. a failing send is retried 3 times\n2. a permanent failure returns false\n   after the third attempt\n\n## Assumptions\n- 1. not a criterion";
  assert.deepEqual(extractAcceptanceCriteria(ctx), ["AC1: a failing send is retried 3 times", "AC2: a permanent failure returns false after the third attempt"]);
});

test("labelled criteria keep their label, with or without a heading; duplicates collapse; no criteria gives []", () => {
  assert.deepEqual(extractAcceptanceCriteria("AC1: retry 3 times\nAC2: return false at the end\nPlan: loop"), ["AC1: retry 3 times", "AC2: return false at the end"]);
  assert.deepEqual(extractAcceptanceCriteria("### Acceptance criteria\n- **AC4**: x\n- plain y\n- plain y"), ["AC4: x", "AC2: plain y"]);
  assert.deepEqual(extractAcceptanceCriteria("just a plan, no criteria\n- step one"), []);
});

// ---------- callers and tests ----------

const repo = join(dir, "repo");
mkdirSync(join(repo, "src"), { recursive: true });
mkdirSync(join(repo, "test"));
const g = (...a: string[]) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...a], { cwd: repo, encoding: "utf8" });
g("init", "-q", "-b", "main");
writeFileSync(join(repo, "src", "mailer.js"), "export function sendEmail(m) { return true; }\n");
writeFileSync(join(repo, "src", "app.js"), "import { sendEmail } from './mailer.js';\nsendEmail('x');\n");
writeFileSync(join(repo, "src", "unrelated.js"), "export const other = 1;\n");
writeFileSync(join(repo, "test", "mailer.test.js"), "// covers the mailer, no symbol named\n");
g("add", "-A"); g("commit", "-q", "-m", "base");
g("checkout", "-q", "-b", "story/r");
writeFileSync(join(repo, "src", "mailer.js"), "export function sendEmail(m, tries = 3) { return tries > 0; }\n");
g("add", "-A"); g("commit", "-q", "-m", "change");

test("exported names are taken from added and removed lines only", () => {
  const p = "+++ b/x.ts\n-export function oldName() {}\n+export async function sendEmail() {}\n+export { alpha as beta, gamma }\n+function hidden() {}\n+export const ok = 1;\n+def public_fn():\n+def _private():\n+func Handle() {}\n context export function untouched() {}\n";
  assert.deepEqual(changedSymbols(p).sort(), ["Handle", "beta", "gamma", "oldName", "public_fn", "sendEmail"]);
});

test("callers and existing tests come from the branch, and the changed files themselves are left out", async () => {
  const d = await branchDiff(repo, "story/r");
  const r = await relatedFiles(repo, "story/r", d);
  assert.deepEqual(r.symbols, ["sendEmail"]);
  assert.deepEqual(r.callers, [{ file: "src/app.js", uses: ["sendEmail"] }]);
  assert.deepEqual(r.tests, [{ file: "test/mailer.test.js", why: "named after a changed file" }]);
});

test("the review input has the checklist, the related files and the checks that passed", async () => {
  const d = await branchDiff(repo, "story/r");
  const related = await relatedFiles(repo, "story/r", d);
  const text = reviewInstructions({ context: "## Acceptance Criteria\n1. retries 3 times\n2. gives up", branch: "story/r", diff: d, related, precheck: "- lint: passed" });
  assert.match(text, /ACCEPTANCE CHECKLIST \(2\)[\s\S]*- \[ \] AC1: retries 3 times\n- \[ \] AC2: gives up/);
  assert.match(text, /RELATED FILES[\s\S]*- src\/app\.js \(uses sendEmail\)[\s\S]*- test\/mailer\.test\.js/);
  assert.match(text, /AUTOMATED CHECKS ALREADY RUN[\s\S]*lint: passed/);
  const bare = reviewInstructions({ context: "plan only", branch: "story/r", diff: d });
  assert.match(bare, /ACCEPTANCE CHECKLIST: none could be found/);
  assert.ok(!bare.includes("RELATED FILES") && !bare.includes("AUTOMATED CHECKS"));
});

// ---------- lint and typecheck ----------

const ok = `node -e "process.exit(0)"`;
const bad = `node -e "console.error('boom: 2 type errors'); process.exit(2)"`;

test("a failing check fails the pre-review and its output is in the report; a passing one does not", async () => {
  const fail = await runPrecheck({ projectRoot: repo, branch: "story/r", lint: ok, typecheck: bad });
  assert.equal(fail.ok, false);
  assert.deepEqual(fail.checks.slice(0, 2).map((c) => c.status), ["passed", "failed"]);
  assert.match(fail.report, /typecheck: FAILED \(exit 2\)[\s\S]*boom: 2 type errors/);
  const pass = await runPrecheck({ projectRoot: repo, branch: "story/r", lint: ok, typecheck: ok });
  assert.equal(pass.ok, true);
});

test("a check with no command, or run on the wrong branch, is skipped with the reason and does not fail", async () => {
  const none = await runPrecheck({ projectRoot: repo, branch: "story/r", lint: null, typecheck: null });
  assert.equal(none.ok, true);
  assert.match(none.report, /lint: skipped, no lint command found/);
  const wrong = await runPrecheck({ projectRoot: repo, branch: "story/other", lint: bad, typecheck: bad });
  assert.equal(wrong.ok, true, "judging the wrong code would be worse than not checking");
  assert.match(wrong.report, /is on 'story\/r', not 'story\/other'/);
});

test("a check that runs too long is a failure", async () => {
  const slow = await runPrecheck({ projectRoot: repo, branch: "story/r", lint: `node -e "setTimeout(()=>{},20000)"`, typecheck: null, timeoutMs: 300 });
  assert.equal(slow.ok, false);
  assert.equal(slow.checks[0].status, "timeout");
});

// ---------- built-in forbidden-shape scan ----------

const { scanPatch } = await import("../dispatch/shape-check.js");

test("scanPatch reports forbidden shapes on added C# lines only, with file and line, and honours the allow marker", () => {
  const patch = [
    "diff --git a/A.cs b/A.cs", "--- a/A.cs", "+++ b/A.cs", "@@ -1,2 +10,6 @@",
    "+  async void Bad() { }",
    "+  void Ok() { try { x(); } catch (Exception e) { throw; } }",
    "+  var r = FooAsync().Result;",
    "+  catch (Exception ex) { throw ex; } // allow-forbidden: legacy shim",
    "+  // TODO PM-12 fine",
    "+  // TODO nope",
    "+  var q = \"SELECT * FROM T WHERE Id=\" + id;",
    " context line with throw ex; is not an added line",
    "diff --git a/Foo.Designer.cs b/Foo.Designer.cs", "+++ b/Foo.Designer.cs", "@@ -0,0 +1 @@", "+async void Generated() { }",
    "diff --git a/readme.md b/readme.md", "+++ b/readme.md", "@@ -0,0 +1 @@", "+async void in docs",
  ].join("\n");
  const hits = scanPatch(patch);
  assert.deepEqual(hits.map((h) => [h.file, h.line]), [["A.cs", 10], ["A.cs", 12], ["A.cs", 15], ["A.cs", 16]]);
  assert.match(hits[0].message, /async void/);
  assert.match(hits[1].message, /\.Result/);
  assert.match(hits[2].message, /TODO/);
  assert.match(hits[3].message, /SQL/);
});

test("the shapes check fails the pre-review on a bad C# branch, only warns in warn mode, is off when off, and does not apply the C# shapes to other files", async () => {
  const cs = join(dir, "cs-repo");
  mkdirSync(cs);
  const cg = (...a: string[]) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...a], { cwd: cs, encoding: "utf8" });
  cg("init", "-q", "-b", "main");
  writeFileSync(join(cs, "Old.cs"), "class Old { void M() { try { } catch (Exception ex) { throw ex; } } }\n");
  cg("add", "-A"); cg("commit", "-q", "-m", "base");
  cg("checkout", "-q", "-b", "story/cs");
  writeFileSync(join(cs, "New.cs"), "class New { async void Bad() { } }\n");
  cg("add", "-A"); cg("commit", "-q", "-m", "feat");
  const run = (mode: "off" | "warn" | "fail", branch = "story/cs") => runPrecheck({ projectRoot: cs, branch, lint: null, typecheck: null, shapes: { mode, base: "main" } });

  const fail = await run("fail");
  assert.equal(fail.ok, false);
  assert.match(fail.report, /shapes: FAILED[\s\S]*New\.cs:1: `async void`/);
  assert.ok(!fail.report.includes("Old.cs"), "existing code is not judged");

  const warn = await run("warn");
  assert.equal(warn.ok, true);
  assert.match(warn.report, /shapes: passed \(1 warning\(s\)[\s\S]*New\.cs:1/);

  assert.ok(!(await run("off")).checks.some((c) => c.name === "shapes"));

  cg("checkout", "-q", "-b", "story/docs", "main");
  writeFileSync(join(cs, "notes.md"), "async void\n");
  cg("add", "-A"); cg("commit", "-q", "-m", "docs");
  const docs = await run("fail", "story/docs");
  assert.equal(docs.ok, true);
  assert.match(docs.report, /shapes: passed/, "the C# shapes are not applied to a non-C# file (NOSONAR and sonar-project.properties are, in any file)");
});

test("commands are detected from the repo, config overrides them, and 'none' turns one off", () => {
  const p = join(dir, "node-proj");
  mkdirSync(p);
  assert.equal(detectLintCommand(p), null);
  writeFileSync(join(p, "package.json"), JSON.stringify({ scripts: { lint: "eslint .", "type-check": "tsc" }, devDependencies: { typescript: "5" } }));
  assert.equal(detectLintCommand(p), "npm run lint");
  assert.equal(detectTypecheckCommand(p), "npm run type-check");
  writeFileSync(join(p, "package.json"), JSON.stringify({ devDependencies: { typescript: "5" } }));
  writeFileSync(join(p, "tsconfig.json"), "{}");
  assert.equal(detectTypecheckCommand(p), "npx --no-install tsc --noEmit");
  const key = p.split("\\").join("/");
  writeCfg({ projects: { [key]: { lint_command: "make lint", typecheck_command: "none" } } });
  assert.equal(detectLintCommand(p), "make lint");
  assert.equal(detectTypecheckCommand(p), null);
  const py = join(dir, "py-proj");
  mkdirSync(py);
  writeFileSync(join(py, "pyproject.toml"), "[tool.ruff]\nline-length = 100\n[tool.mypy]\nstrict = true\n");
  assert.equal(detectLintCommand(py), "ruff check .");
  assert.equal(detectTypecheckCommand(py), "mypy .");
  writeCfg();
});

// ---------- how often a human overrules an approval ----------

const seedReview = (id: string, verdict: string | null, status = "completed") => {
  mkdirSync(dispatchDir(id), { recursive: true });
  writeFileSync(metaFile(id), JSON.stringify({ dispatch_id: id, kind: "analysis", task_id: "x", platform: "copilot", project_root: repo, status, started_at: "2026-01-01T00:00:00Z", artifact: verdict ? `# Review: t\n\n## Verdict\n${verdict} — because\n\n## Findings\nNone.\n` : "no template" }));
};
const review = (task: string, id: string, platform = "copilot", independent = true) => recordReviewStarted({ task_id: task, dispatch_id: id, project_root: repo, platform, independent });

test("the verdict is read from the review's Verdict section", () => {
  assert.equal(parseVerdict("# Review: x\n\n## Verdict\napprove — fine\n"), "approve");
  assert.equal(parseVerdict("## Verdict\n**changes-requested** — no\n"), "changes-requested");
  assert.equal(parseVerdict("## Verdict\napproved by me\n"), null);
  assert.equal(parseVerdict(undefined), null);
});

test("approvals the human accepted or overruled, and changes-requested the human agreed with or dismissed, are counted separately", () => {
  const cases: [string, string, "sent_back" | "done"][] = [
    ["a1", "approve", "done"], ["a2", "approve", "done"], ["a3", "approve", "sent_back"],
    ["c1", "changes-requested", "sent_back"], ["c2", "changes-requested", "done"],
  ];
  const ids = ["d_b0000001", "d_b0000002", "d_b0000003", "d_b0000004", "d_b0000005"];
  cases.forEach(([, verdict, decision], i) => {
    seedReview(ids[i], verdict);
    review(`T-${i}`, ids[i], i === 4 ? "claude" : "copilot", i !== 4);
    const d = recordHumanDecision(`T-${i}`, decision, "because");
    assert.equal(d?.verdict, verdict);
  });
  const s = reviewStats({ projectRoot: repo });
  assert.equal(s.approved_accepted, 2);
  assert.equal(s.approved_overruled, 1);
  assert.equal(s.changes_agreed, 1);
  assert.equal(s.changes_dismissed, 1);
  assert.equal(s.approvals_decided, 3);
  assert.ok(Math.abs(s.overrule_rate! - 1 / 3) < 1e-9);
  assert.equal(s.by_platform.copilot.approved_overruled, 1);
  assert.equal(s.not_independent.changes_dismissed, 1);
  assert.match(s.reading, /Too few approved reviews/);
  assert.match(formatStats(s), /Overrule rate[^\n]*33%[^\n]*3 approvals/);
});

test("a decision answers only the latest review of its task, once; a task with no AI review records nothing", () => {
  seedReview("d_c0000001", "approve");
  seedReview("d_c0000002", "changes-requested");
  review("T-twice", "d_c0000001");
  review("T-twice", "d_c0000002");
  assert.equal(recordHumanDecision("T-twice", "sent_back", "r")?.review_dispatch_id, "d_c0000002");
  assert.equal(recordHumanDecision("T-twice", "done", "r")?.review_dispatch_id, "d_c0000001", "the older review is still unanswered");
  assert.equal(recordHumanDecision("T-twice", "done", "r"), null);
  assert.equal(recordHumanDecision("T-never-reviewed", "done", "r"), null);
});

test("a review that failed or printed no verdict is counted as such, not as an approval", () => {
  seedReview("d_d0000001", "approve", "failed");
  seedReview("d_d0000002", null);
  review("T-f", "d_d0000001"); review("T-n", "d_d0000002");
  assert.equal(recordHumanDecision("T-f", "done", "r")?.verdict, null);
  assert.equal(recordHumanDecision("T-n", "done", "r")?.verdict, null);
  assert.equal(reviewStats({ projectRoot: repo }).no_verdict, 2);
});

test("a long run of approvals nobody overruled is flagged as a possible rubber stamp", () => {
  const other = join(dir, "other-repo");
  for (let i = 0; i < 6; i++) {
    const id = `d_e000000${i}`;
    seedReview(id, "approve");
    recordReviewStarted({ task_id: `T-e${i}`, dispatch_id: id, project_root: other, platform: "copilot", independent: true });
    recordHumanDecision(`T-e${i}`, "done", "ok");
  }
  const s = reviewStats({ projectRoot: other });
  assert.equal(s.overrule_rate, 0);
  assert.match(s.reading, /rubber-stamping/);
  assert.equal(reviewStats({ projectRoot: join(dir, "nowhere") }).reviews_started, 0);
});

test("leaving the review stage in the workflow logs the human's decision against the AI review", () => {
  const wf = new Workflow();
  const t = wf.createTask({ project_root: "/r", title: "w", source: "adhoc", flags: { files_affected: 1, reversible: true, breaking: false, has_precedent: true, requirement_clarity: "high" } });
  seedReview("d_f0000001", "approve");
  recordReviewStarted({ task_id: t.task_id, dispatch_id: "d_f0000001", project_root: "/r", platform: "copilot", independent: true });
  wf.transition(t.task_id, "test", "coded");
  wf.transition(t.task_id, "review", "green");
  wf.transition(t.task_id, "implementation", "human found a bug the reviewer missed");
  const s = reviewStats({ projectRoot: "/r" });
  assert.equal(s.approved_overruled, 1);
  assert.equal(s.awaiting_decision, 0);
});
