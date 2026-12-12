import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

const dir = mkdtempSync(join(tmpdir(), "sdlc-sec-"));
process.env.SDLC_DATA_DIR = dir;
const cfgPath = join(dir, "config.json");
process.env.SDLC_CONFIG = cfgPath;
const cfg = (project: object = {}) => writeFileSync(cfgPath, JSON.stringify({ default_platform: "claude", platforms: { claude: {} }, projects: { [root]: project } }));
const root = join(dir, "app").replaceAll("\\", "/");
mkdirSync(root);
cfg();

const { runPrecheck } = await import("../plugins/sdlc/dispatch/precheck.js");
const { detectAuditCommand, detectStaticCommand, cannotRun, foundDespiteExitZero, dependencyOf, dependencyChanges } = await import("../plugins/sdlc/dispatch/security.js");
const { reviewInstructions } = await import("../plugins/sdlc/dispatch/review.js");

const g = (...a: string[]) => execFileSync("git", a, { cwd: root, stdio: ["ignore", "pipe", "ignore"] });
g("init", "-q", "-b", "main"); g("config", "user.email", "t@t"); g("config", "user.name", "t");
writeFileSync(join(root, "package.json"), JSON.stringify({ name: "app", scripts: { test: "node --test" }, dependencies: { left: "^1.0.0" } }, null, 2));
writeFileSync(join(root, "package-lock.json"), "{}");
g("add", "-A"); g("commit", "-q", "-m", "base");
g("checkout", "-q", "-b", "story/dep");

const ok = `node -e "process.exit(0)"`;
const finding = `node -e "console.error('1 high severity vulnerability in left@1.0.0'); process.exit(1)"`;

test("the audit command is detected from the lock file, a configured one wins, and none turns it off; static analysis is only ever configured", () => {
  assert.equal(detectAuditCommand(root), "npm audit --audit-level=high");
  cfg({ dependency_audit_command: "npm audit --omit=dev" });
  assert.equal(detectAuditCommand(root), "npm audit --omit=dev");
  cfg({ dependency_audit_command: "none" });
  assert.equal(detectAuditCommand(root), null);
  cfg({ static_analysis_command: "semgrep --config auto --error" });
  assert.equal(detectStaticCommand(root), "semgrep --config auto --error");
  cfg();
  assert.equal(detectStaticCommand(root), null, "no tool is assumed");
  const other = mkdtempSync(join(tmpdir(), "sec-other-"));
  assert.equal(detectAuditCommand(other), null);
  writeFileSync(join(other, "App.csproj"), "<Project/>");
  assert.match(detectAuditCommand(other)!, /^dotnet list package --vulnerable/);
});

test("a failing audit or static analysis fails the pre-review with its output; a passing one does not", async () => {
  const r = await runPrecheck({ projectRoot: root, branch: "story/dep", lint: null, typecheck: null, audit: finding, staticAnalysis: ok });
  assert.equal(r.ok, false);
  assert.deepEqual(r.checks.map((c) => [c.name, c.status]), [["lint", "skipped"], ["typecheck", "skipped"], ["dependency_audit", "failed"], ["static_analysis", "passed"]]);
  assert.match(r.report, /dependency_audit: FAILED \(exit 1\)[\s\S]*1 high severity vulnerability/);
  const s = await runPrecheck({ projectRoot: root, branch: "story/dep", lint: null, typecheck: null, audit: ok, staticAnalysis: finding });
  assert.equal(s.ok, false);
  assert.equal(s.checks[3].status, "failed");
  assert.equal((await runPrecheck({ projectRoot: root, branch: "story/dep", lint: null, typecheck: null, audit: ok, staticAnalysis: ok })).ok, true);
});

test("output that quotes a secret is redacted before it is reported", async () => {
  const secret = "ghp_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8";
  const r = await runPrecheck({ projectRoot: root, branch: "story/dep", lint: null, typecheck: null, audit: `node -e "console.error('found token ghp_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'); process.exit(1)"`, staticAnalysis: null });
  assert.equal(r.checks[2].status, "failed");
  assert.ok(!r.report.includes(secret), "a tool's output is never passed on raw");
});

test("a tool that is not installed, or an audit with no network, is skipped and says so; it is never a pass and never a finding", async () => {
  assert.match(cannotRun(127, "")!, /not installed/);
  assert.match(cannotRun(1, "'pip-audit' is not recognized as an internal or external command")!, /not installed/);
  assert.match(cannotRun(1, "npm error code ENOTFOUND")!, /no network/);
  assert.equal(cannotRun(1, "1 high severity vulnerability"), null, "findings are findings");
  const r = await runPrecheck({ projectRoot: root, branch: "story/dep", lint: null, typecheck: null, audit: `node -e "console.error('request to https://registry failed, reason: getaddrinfo ENOTFOUND'); process.exit(1)"`, staticAnalysis: null });
  assert.equal(r.ok, true);
  assert.equal(r.checks[2].status, "skipped");
  assert.match(r.report, /dependency_audit: skipped, could not run: the audit could not reach/);
});

test("dotnet's vulnerable-package list exits 0 even when it finds something: its output decides", async () => {
  const cmd = "dotnet list package --vulnerable --include-transitive";
  assert.equal(foundDespiteExitZero(cmd, "The given project `A` has the following vulnerable packages\n   > Newtonsoft.Json 9.0.1"), true);
  assert.equal(foundDespiteExitZero(cmd, "The given project `A` has no vulnerable packages given the current sources."), false);
  assert.equal(foundDespiteExitZero("npm audit", "has the following vulnerable packages"), false, "only for that command");
  const echo = `node -e "console.log('The given project has the following vulnerable packages')" # dotnet list package --vulnerable`;
  const r = await runPrecheck({ projectRoot: root, branch: "story/dep", lint: null, typecheck: null, audit: echo, staticAnalysis: null });
  assert.equal(r.checks[2].status, "failed");
});

test("a check on the wrong branch is skipped, so the audit never judges other code", async () => {
  const r = await runPrecheck({ projectRoot: root, branch: "story/other", lint: null, typecheck: null, audit: finding, staticAnalysis: finding });
  assert.equal(r.ok, true);
  assert.match(r.report, /dependency_audit: skipped, .* is on 'story\/dep', not 'story\/other'/);
});

test("dependencies a branch adds or changes in manifest files are named for the reviewer", async () => {
  assert.equal(dependencyOf("package.json", '+    "express": "^4.19.2",'), "express ^4.19.2");
  assert.equal(dependencyOf("package.json", '+    "test": "node --test"'), null, "a script is not a dependency");
  assert.equal(dependencyOf("src/App/App.csproj", '+    <PackageReference Include="Newtonsoft.Json" Version="13.0.3" />'), "Newtonsoft.Json 13.0.3");
  assert.equal(dependencyOf("requirements.txt", "+requests>=2.31"), "requests >=2.31");
  assert.equal(dependencyOf("requirements.txt", "+-r base.txt"), null);
  assert.equal(dependencyOf("go.mod", "+\tgithub.com/google/uuid v1.6.0"), "github.com/google/uuid v1.6.0");
  assert.equal(dependencyOf("README.md", "+express 4"), null);
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "app", scripts: { test: "node --test" }, dependencies: { left: "^1.0.0", "leftpad-ng": "^0.0.1" } }, null, 2));
  writeFileSync(join(root, "notes.txt"), "not a manifest\n");
  g("add", "-A"); g("commit", "-q", "-m", "add a dependency");
  const deps = await dependencyChanges(root, "main", "story/dep");
  assert.deepEqual(deps, ["package.json: leftpad-ng ^0.0.1"]);
  const text = reviewInstructions({ context: "x", branch: "story/dep", diff: { base: "main", files: [], stat: "", patch: "", truncated: false, omitted: [] } as any, criteria: [], dependencies: deps });
  assert.match(text, /NEW OR CHANGED DEPENDENCIES \(1\)[\s\S]*- package\.json: leftpad-ng \^0\.0\.1/);
  assert.ok(!reviewInstructions({ context: "x", branch: "story/dep", diff: { base: "main", files: [], stat: "", patch: "", truncated: false, omitted: [] } as any, criteria: [] }).includes("NEW OR CHANGED DEPENDENCIES"));
  assert.deepEqual(await dependencyChanges(root, "main", "no-such-branch"), [], "a ref that cannot be diffed names nothing");
});
