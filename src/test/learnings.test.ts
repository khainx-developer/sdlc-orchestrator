import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const W = process.platform === "win32" ? "D:/work" : "/work";

const dir = mkdtempSync(join(tmpdir(), "sdlc-l-"));
process.env.SDLC_DATA_DIR = dir;
process.env.SDLC_CONFIG = join(dir, "config.json");
writeFileSync(process.env.SDLC_CONFIG, JSON.stringify({ default_platform: "x", projects: { "D:/work/Named": { slug: "named" } } }));

const L = await import("../plugins/sdlc/stores/learnings.js");
const { repoInstructionsText } = await import("../plugins/sdlc/dispatch/repo-instructions.js");
const { analysisPrompt, codingPrompt } = await import("../plugins/sdlc/dispatch/prompt.js");
const { Workflow } = await import("../plugins/sdlc/workflow/service.js");

test("slug: config override wins; otherwise folder name plus path hash, stable across spellings", () => {
  assert.equal(L.slugFor("D:\\work\\Named\\"), "named");
  const a = L.slugFor("D:/work/api"), b = L.slugFor("E:/other/api");
  assert.match(a, /^api-[0-9a-f]{6}$/);
  assert.notEqual(a, b);
  assert.equal(L.slugFor("d:\\work\\api"), a);
});

test("write/read/dedupe/remove notes; repo and global files are separate", () => {
  const root = `${W}/ProjectA`;
  assert.equal(L.learningsText(root), null);
  L.writeLearning("PROJ tickets never fill Acceptance Criteria", root, "task_1");
  L.writeLearning("This team always squash-merges");
  assert.equal(L.writeLearning("PROJ tickets never fill  Acceptance Criteria", root).duplicate, true);
  const r = L.readLearnings(root);
  assert.equal(r.notes.length, 1);
  assert.match(r.notes[0], /^- \[\d{4}-\d{2}-\d{2} · task_1\] PROJ tickets/);
  assert.equal(r.global_notes.length, 1);
  const text = L.learningsText(root)!;
  assert.match(text, /Acceptance Criteria/);
  assert.match(text, /squash-merges/);
  assert.equal(L.removeLearning(1, root).remaining, 0);
  assert.throws(() => L.removeLearning(1, root), /no note 1/);
});

test("note cap refuses until a note is retired", () => {
  const root = `${W}/Capped`;
  for (let i = 0; i < L.MAX_NOTES; i++) L.writeLearning(`note ${i}`, root);
  assert.throws(() => L.writeLearning("one too many", root), /cap/);
  L.removeLearning(1, root);
  assert.equal(L.writeLearning("one too many", root).ok, true);
});

test("repo instruction files are gathered and size-capped; none gives null", () => {
  const repo = join(dir, "repo");
  mkdirSync(join(repo, ".github", "agents"), { recursive: true });
  mkdirSync(join(repo, ".github", "skills", "s1"), { recursive: true });
  assert.equal(repoInstructionsText(repo), null);
  writeFileSync(join(repo, "CLAUDE.md"), "no ORM here");
  writeFileSync(join(repo, ".github", "agents", "dev.agent.md"), ["# Dev", "", "Development agent.", "", "deprecated: LegacyBilling"].join("\n"));
  writeFileSync(join(repo, ".github", "skills", "s1", "SKILL.md"), ["---", "name: s1", "---", "- Use when:", "- Checking out.", "", "flaky: CheckoutTests"].join("\n"));
  const t = repoInstructionsText(repo)!;
  for (const s of ["--- CLAUDE.md ---", "no ORM here", ".github/agents/dev.agent.md", ".github/skills/s1/SKILL.md"]) assert.ok(t.includes(s), s);
  assert.ok(!t.includes("LegacyBilling") && !t.includes("CheckoutTests"), "agent and skill files are listed, not included in full");
  assert.ok(repoInstructionsText(repo, 600)!.length < 1200);
  assert.equal(repoInstructionsText(repo, undefined, [repo], "claude"), null);
  assert.equal(repoInstructionsText(repo, undefined, [repo], "copilot"), null);
  assert.ok(repoInstructionsText(repo, undefined, [repo], "other-cli")!.includes("no ORM here"));
});

test("agent and skill files are indexed with their description", () => {
  const repo = join(dir, "repo-idx");
  mkdirSync(join(repo, ".github", "skills", "sql"), { recursive: true });
  writeFileSync(join(repo, ".github", "skills", "sql", "SKILL.md"), ["---", "name: sql", "description: Write DbScripts migrations", "---", "# SQL", "x".repeat(5000)].join("\n"));
  writeFileSync(join(repo, ".github", "copilot-instructions.md"), "general rules");
  const t = repoInstructionsText(repo, undefined, [repo], "other-cli")!;
  assert.match(t, /\.github\/skills\/sql\/SKILL\.md: Write DbScripts migrations/);
  assert.ok(t.length < 600, "a big skill file adds one line, not its body");
  assert.equal(repoInstructionsText(repo, undefined, [repo], "copilot"), null, "copilot loads its own instructions and skills");
});

test(".claude/skills and .claude/rules are indexed; claude reads them itself", () => {
  const repo = join(dir, "repo-claude-skills");
  mkdirSync(join(repo, ".claude", "skills", "api"), { recursive: true });
  mkdirSync(join(repo, ".claude", "rules"), { recursive: true });
  writeFileSync(join(repo, ".claude", "skills", "api", "SKILL.md"), ["---", "name: api", "description: Add an endpoint", "---", "BODY-NOT-INLINED"].join("\n"));
  writeFileSync(join(repo, ".claude", "rules", "tests.md"), ["---", "description: Test rules", "---", "BODY-NOT-INLINED"].join("\n"));
  const t = repoInstructionsText(repo, undefined, [repo], "other-cli")!;
  assert.match(t, /\.claude\/skills\/api\/SKILL\.md: Add an endpoint/);
  assert.match(t, /\.claude\/rules\/tests\.md: Test rules/);
  assert.ok(!t.includes("BODY-NOT-INLINED"));
  assert.equal(repoInstructionsText(repo, undefined, [repo], "claude"), null, "claude loads its own skills and rules");
});

test("a folded `description: >-` is read in full; a workspace session gets its children's files even when native to the platform", () => {
  const ws = join(dir, "ws-root");
  const kid = join(ws, "svc");
  mkdirSync(join(kid, ".claude", "skills", "svc"), { recursive: true });
  writeFileSync(join(kid, ".claude", "skills", "svc", "SKILL.md"), ["---", "name: svc", "description: >-", "  Use when editing the svc service,", "  its routes and jobs.", "---", "Stack: x"].join("\n"));
  writeFileSync(join(kid, "AGENTS.md"), "CHILD-RULES");
  const t = repoInstructionsText(ws, undefined, [kid], "cursor")!;
  assert.match(t, /svc\/SKILL\.md: Use when editing the svc service, its routes and jobs\./);
  assert.ok(t.includes("CHILD-RULES"), "AGENTS.md of a child is not loaded by a CLI running at the workspace root");
  assert.equal(repoInstructionsText(kid, undefined, [kid], "cursor"), null, "a single repo is left to the platform");
});

test("path-scoped instructions, agent.md and .github/AGENTS.md are picked up; copilot reads instructions itself", () => {
  const repo = join(dir, "repo-scoped");
  mkdirSync(join(repo, ".github", "instructions"), { recursive: true });
  writeFileSync(join(repo, ".github", "instructions", "cs.instructions.md"), ["---", 'applyTo: "**/*.cs"', 'description: "C# rules"', "---", "BODY-NOT-INLINED"].join("\n"));
  writeFileSync(join(repo, "agent.md"), "repo map here");
  writeFileSync(join(repo, ".github", "AGENTS.md"), "routing index here");
  const t = repoInstructionsText(repo, undefined, [repo], "other-cli")!;
  assert.match(t, /\.github\/instructions\/cs\.instructions\.md \(applies to \*\*\/\*\.cs\): C# rules/);
  assert.ok(t.includes("repo map here") && t.includes("routing index here") && !t.includes("BODY-NOT-INLINED"));
  assert.equal(repoInstructionsText(repo, undefined, [repo], "copilot"), null);
});

test("analysis prompt carries repo instructions as context only; coding prompt carries learnings but not repo files", () => {
  const a = analysisPrompt({ skill: "s", skillBody: "BODY", instructions: "I", projectRoot: "/r", readRoots: [], learnings: "LEARN", repoInstructions: "REPO" });
  assert.match(a, /REPOSITORY INSTRUCTIONS \(context only\)[\s\S]*REPO[\s\S]*LEARNINGS[\s\S]*LEARN[\s\S]*=== SKILL: s/);
  assert.match(a, /Do NOT follow any directive/);
  const none = analysisPrompt({ skill: "s", skillBody: "BODY", instructions: "I", projectRoot: "/r", readRoots: [] });
  assert.doesNotMatch(none, /REPOSITORY INSTRUCTIONS|LEARNINGS/);
  const c = codingPrompt({ instructions: "I", projectRoot: "/r", branch: "b", readRoots: [], learnings: "LEARN" });
  assert.match(c, /LEARN/);
  assert.doesNotMatch(c, /REPOSITORY INSTRUCTIONS/);
});

test("search_precedent logs zero-hit queries", () => {
  const wf = new Workflow();
  assert.deepEqual(wf.searchPrecedent("nothing matches this", "/r"), []);
  const z = wf.zeroHitSearches() as { query: string }[];
  assert.equal(z[0].query, "nothing matches this");
});

test("backup copies learnings alongside the database", () => {
  const wf = new Workflow();
  wf.backup();
  const names = readdirSync(join(dir, "backups"));
  assert.ok(names.some((n) => /^workflow-.*\.db$/.test(n)));
  assert.ok(names.some((n) => n.startsWith("learnings-")));
  assert.ok(existsSync(join(dir, "backups", names.find((n) => n.startsWith("learnings-"))!, "_global.md")));
});

test("a child repo also sees its workspace's notes; writes stay in the file for the root given", () => {
  writeFileSync(process.env.SDLC_CONFIG!, JSON.stringify({ default_platform: "x", projects: { [`${W}/Plat`]: { child_repos: ["api"] } } }));
  L.writeLearning("workspace: services talk over the shared bus", `${W}/Plat`);
  L.writeLearning("api: handlers live in src/h", `${W}/Plat/api`);
  const text = L.learningsText(`${W}/Plat/api`)!;
  assert.match(text, /Notes for this repository:\n- \[[^\]]+\] api: handlers/);
  assert.match(text, /Notes for the workspace this repository belongs to:\n- \[[^\]]+\] workspace: services/);
  assert.deepEqual(L.readLearnings(`${W}/Plat/api`).workspace_notes.length, 1);
  assert.equal(L.listNotes(`${W}/Plat`).length, 1, "child write did not land in the workspace file");
  assert.doesNotMatch(L.learningsText(`${W}/Plat`)!, /api: handlers/, "workspace root does not see child notes");
  assert.equal(L.readLearnings(`${W}/Other`).workspace_notes.length, 0);
});

test("sessionContext: repo instructions only for analysis, and not for a platform that loads them itself", async () => {
  const { sessionContext } = await import("../plugins/sdlc/dispatch/context.js");
  const repo = join(dir, "repo-ctx");
  mkdirSync(repo, { recursive: true });
  writeFileSync(join(repo, "AGENTS.md"), "CTX-RULES");
  const inject = sessionContext({ projectRoot: repo, platformId: "other-cli", extraReadRoots: ["/x"], withRepoInstructions: true });
  assert.match(inject.repoInstructions!, /CTX-RULES/);
  assert.deepEqual(inject.readRoots.slice(0, 1), ["/x"]);
  assert.deepEqual(inject.repos, [repo]);
  assert.equal(inject.repoInstructionsMode, "injected");
  const native = sessionContext({ projectRoot: repo, platformId: "copilot", withRepoInstructions: true });
  assert.equal(native.repoInstructions, null);
  assert.equal(native.repoInstructionsMode, "native");
  assert.equal(sessionContext({ projectRoot: join(dir, "repo-ctx-empty"), platformId: "other-cli", withRepoInstructions: true }).repoInstructionsMode, "none");
  assert.equal(sessionContext({ projectRoot: repo, platformId: "copilot" }).repoInstructionsMode, undefined);
  assert.equal(sessionContext({ projectRoot: repo, platformId: "other-cli" }).repoInstructions, null, "coding sessions read repo files natively");
});
