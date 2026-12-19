import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.SDLC_DATA_DIR = mkdtempSync(join(tmpdir(), "sdlc-"));
const { Workflow } = await import("../plugins/sdlc/workflow/service.js");
(await import("./auto-assess.js")).autoAssessAll(Workflow);
const { updatePolicy } = await import("../plugins/sdlc/workflow/policy.js");

const light = { files_affected: 1, reversible: true, breaking: false, has_precedent: true, requirement_clarity: "high" as const };
const REQ = "# Requirement: x\n\n## Acceptance Criteria\n1. a failing send is retried 3 times\n2. a permanent failure returns false\n\n## Open Questions\nNone.\n";
const risky = { ...light, breaking: true };

test("light task skips to implementation; heavy starts at requirement", () => {
  const wf = new Workflow();
  assert.equal(wf.createTask({ project_root: "/r", title: "a", source: "adhoc", flags: light }).stage, "implementation");
  assert.equal(wf.createTask({ project_root: "/r", title: "b", source: "adhoc", flags: risky }).stage, "requirement");
});

test("heavy task cannot reach implementation without artifacts; plan gate needs approval", () => {
  const wf = new Workflow();
  const t = wf.createTask({ project_root: "/r", title: "h", source: "jira", flags: risky, linked_refs: { jira_key: "P-1" } });
  assert.equal(t.branch, "story/P-1");
  assert.throws(() => wf.transition(t.task_id, "implementation", "x"), /artifact missing|requires human approval/);
  for (const s of ["requirement", "design", "plan"]) wf.recordArtifact(t.task_id, s, s === "requirement" ? REQ : `${s} body about webhook retry`);
  assert.throws(() => wf.transition(t.task_id, "plan", "skip to plan"), /requirement.*requires human approval/);
  wf.approve(t.task_id, "requirement", "approver-a");
  wf.transition(t.task_id, "plan", "skip to plan");
  assert.throws(() => wf.transition(t.task_id, "implementation", "x"), /requires human approval/);
  wf.approve(t.task_id, "plan", "approver-a");
  assert.equal(wf.transition(t.task_id, "implementation", "go").stage, "implementation");
});

test("artifact revision invalidates earlier approval; versions increment", () => {
  const wf = new Workflow();
  const t = wf.createTask({ project_root: "/r", title: "v", source: "adhoc", flags: risky });
  for (const s of ["requirement", "design", "plan"]) wf.recordArtifact(t.task_id, s, s === "requirement" ? REQ : s);
  wf.approve(t.task_id, "requirement", "me");
  wf.transition(t.task_id, "plan", "x");
  wf.approve(t.task_id, "plan", "me");
  assert.equal(wf.recordArtifact(t.task_id, "plan", "revised").version, 2);
  assert.throws(() => wf.transition(t.task_id, "implementation", "x"), /requires human approval/);
});

test("a revision recorded in the same millisecond as the approval still invalidates it", () => {
  mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  try {
    const wf = new Workflow();
    const t = wf.createTask({ project_root: "/r", title: "tie", source: "adhoc", flags: risky });
    for (const s of ["requirement", "design", "plan"]) wf.recordArtifact(t.task_id, s, s === "requirement" ? REQ : s);
    wf.approve(t.task_id, "requirement", "approver-a");
    wf.transition(t.task_id, "plan", "x");
    wf.approve(t.task_id, "plan", "approver-a");
    assert.equal(wf.transition(t.task_id, "implementation", "go").stage, "implementation");
    const u = wf.createTask({ project_root: "/r", title: "tie2", source: "adhoc", flags: risky });
    for (const s of ["requirement", "design", "plan"]) wf.recordArtifact(u.task_id, s, s === "requirement" ? REQ : s);
    wf.approve(u.task_id, "requirement", "approver-a");
    wf.transition(u.task_id, "plan", "x");
    wf.approve(u.task_id, "plan", "approver-a");
    wf.recordArtifact(u.task_id, "plan", "revised");
    assert.throws(() => wf.transition(u.task_id, "implementation", "x"), /requires human approval/);
  } finally {
    mock.timers.reset();
  }
});

test("auto-approve timeout fires and is recorded as auto-timeout", () => {
  const wf = new Workflow();
  updatePolicy({ requires_human_approval: [{ stage: "plan", when: "risky", auto_approve_after_hours: 0.0000001 }, { stage: "verification", when: "always", auto_approve_after_hours: null }] });
  const t = wf.createTask({ project_root: "/r", title: "t", source: "adhoc", flags: risky });
  for (const s of ["requirement", "design", "plan"]) wf.recordArtifact(t.task_id, s, s === "requirement" ? REQ : s);
  wf.transition(t.task_id, "plan", "x");
  const ev: any[] = wf.checkGates();
  assert.ok(ev.some((e) => e.event === "auto_approved" && e.task_id === t.task_id));
  assert.equal(wf.transition(t.task_id, "implementation", "go").stage, "implementation");
});

test("update_policy rejects invalid patch without writing", () => {
  assert.throws(() => updatePolicy({ transitions: { requirement: ["nope"] } }));
  assert.throws(() => updatePolicy({ max_test_retries: "three" }));
});

test("test retry cap, in-flight guard, coordinated release", () => {
  const wf = new Workflow();
  updatePolicy({ max_test_retries: 1 });
  const t = wf.createTask({ project_root: "/r", title: "r", source: "adhoc", flags: light });
  wf.transition(t.task_id, "test", "impl done");
  wf.transition(t.task_id, "implementation", "fail 1");
  wf.transition(t.task_id, "test", "impl done");
  assert.throws(() => wf.transition(t.task_id, "implementation", "fail 2"), /max_test_retries/);
  wf.setDispatch(t.task_id, "d1", "in-flight");
  assert.throws(() => wf.setDispatch(t.task_id, "d2", "in-flight"), /in-flight/);
  wf.setDispatch(t.task_id, "d1", "completed");
  wf.transition(t.task_id, "review", "cap hit", true);
  assert.equal(wf.getTask(t.task_id).needs_attention, true);

  const parent = wf.createTask({ project_root: "/r", title: "p", source: "adhoc", flags: light, coordinated_release: true });
  const a = wf.createTask({ project_root: "/a", title: "a", source: "adhoc", flags: light, parent_task_id: parent.task_id });
  const b = wf.createTask({ project_root: "/b", title: "b", source: "adhoc", flags: light, parent_task_id: parent.task_id });
  for (const c of [a, b]) wf.transition(c.task_id, "test", "x");
  wf.transition(a.task_id, "review", "x");
  assert.throws(() => wf.transition(a.task_id, "done", "x"), /coordinated release/);
  wf.transition(b.task_id, "review", "x");
  assert.equal(wf.transition(a.task_id, "done", "x").stage, "done");
});

test("find_task by jira key / PR, and FTS precedent search", () => {
  const wf = new Workflow();
  const t = wf.createTask({ project_root: "/s", title: "s", source: "jira", flags: light, linked_refs: { jira_key: "Z-9" } });
  wf.updateLinkedRefs(t.task_id, { pr_number: 42 });
  assert.equal(wf.findTask("Z-9").task_id, t.task_id);
  assert.equal(wf.findTask("42").task_id, t.task_id);
  wf.recordArtifact(t.task_id, "requirement", "Add exponential backoff to payment webhook handler");
  const hits = wf.searchPrecedent("webhook backoff", "/s") as any[];
  assert.ok(hits.length >= 1);
});

test("project_root spellings (backslash, slash, trailing slash, drive case) are one repo", () => {
  const wf = new Workflow();
  wf.createTask({ project_root: String.raw`d:\work\Proj` + "\\", title: "n", source: "adhoc", flags: light });
  assert.equal(wf.listPending("D:/work/Proj").length, 1);
  assert.equal(wf.listPending(String.raw`D:\work\Proj`).length, 1);
  assert.equal(wf.listPending("d:/work/Proj/").length, 1);
});

test("resolveRepo: absolute path wins; a registered repo name resolves; unknown or missing fails clearly", async () => {
  const { writeFileSync } = await import("node:fs");
  const cfg = join(process.env.SDLC_DATA_DIR!, "config.json");
  const prev = process.env.SDLC_CONFIG;
  process.env.SDLC_CONFIG = cfg;
  try {
    writeFileSync(cfg, JSON.stringify({ default_platform: "x", projects: { "/w/my-tools": {} } }));
    const wf = new Workflow();
    assert.equal(wf.resolveRepo({ project_root: "/any" }), "/any");
    assert.equal(wf.resolveRepo({ repo: "My-Tools" }), "/w/my-tools");
    assert.throws(() => wf.resolveRepo({ repo: "nope" }), /not registered/);
    assert.throws(() => wf.resolveRepo({}), /project_root/);
  } finally {
    writeFileSync(cfg, "{}");
    if (prev === undefined) delete process.env.SDLC_CONFIG; else process.env.SDLC_CONFIG = prev;
  }
});

test("delete_task removes everything; guards children and in-flight dispatches", () => {
  const wf = new Workflow();
  const p = wf.createTask({ project_root: "/del", title: "p", source: "adhoc", flags: light });
  const c = wf.createTask({ project_root: "/del", title: "c", source: "adhoc", flags: light, parent_task_id: p.task_id });
  wf.recordArtifact(p.task_id, "requirement", "gone soon unique-zebra-term");
  wf.recordEdgeCase(p.task_id, "d", "x", "y");
  assert.throws(() => wf.deleteTask(p.task_id), /child task/);
  wf.setDispatch(c.task_id, "d9", "in-flight");
  assert.throws(() => wf.deleteTask(p.task_id, true), /in-flight/);
  wf.setDispatch(c.task_id, "d9", "completed");
  assert.deepEqual(wf.deleteTask(p.task_id, true).removed.sort(), [p.task_id, c.task_id].sort());
  assert.throws(() => wf.getTask(p.task_id), /unknown task_id/);
  assert.equal((wf.searchPrecedent("unique-zebra-term") as any[]).length, 0);
  assert.equal(wf.listPending("/del").length, 0);
});

test("branch name: default story/{key}; per-repo and global branch_pattern; bad patterns reported not thrown", async () => {
  const { writeFileSync } = await import("node:fs");
  const cfg = join(process.env.SDLC_DATA_DIR!, "config.json");
  const prev = process.env.SDLC_CONFIG;
  process.env.SDLC_CONFIG = cfg;
  try {
    const wf = new Workflow();
    const mk = (root: string, jira?: string) =>
      wf.createTask({ project_root: root, title: "b", source: jira ? "jira" : "adhoc", flags: light, linked_refs: jira ? { jira_key: jira } : {} });

    writeFileSync(cfg, JSON.stringify({ default_platform: "x" }));
    assert.equal(mk("/b1", "P-9").branch, "story/P-9");

    writeFileSync(cfg, JSON.stringify({ default_platform: "x", branch_pattern: "dev/{key}", projects: { "/b2": { branch_pattern: "feature/{jira_key}" } } }));
    assert.equal(mk("/b2", "P-9").branch, "feature/P-9");
    assert.equal(mk("/b3", "P-9").branch, "dev/P-9");
    const adhoc = mk("/b2");
    assert.equal(adhoc.branch, `feature/${adhoc.task_id}`);

    for (const bad of ["feature/{nope}", "fixed-name", "main", "{key}..x", "{key}/"]) {
      writeFileSync(cfg, JSON.stringify({ default_platform: "x", branch_pattern: bad }));
      const t = wf.getTask(adhoc.task_id);
      assert.equal(t.branch, null, bad);
      assert.match((t as any).branch_error, /branch_pattern/, bad);
    }
  } finally { if (prev === undefined) delete process.env.SDLC_CONFIG; else process.env.SDLC_CONFIG = prev; }
});

test("artifacts are Markdown files: DB keeps metadata only, edits are honoured, migration moves legacy rows, delete removes the files", async () => {
  const { existsSync, readFileSync, writeFileSync } = await import("node:fs");
  const wf = new Workflow();
  const t = wf.createTask({ project_root: "/files", title: "f", source: "adhoc", flags: risky });
  const r = wf.recordArtifact(t.task_id, "requirement", "# Req\nfirst");
  assert.ok(r.path.endsWith(join("artifacts", t.task_id, "requirement.v1.md")));
  assert.equal(readFileSync(r.path, "utf8"), "# Req\nfirst");
  assert.equal((wf.db.prepare("SELECT content FROM stage_artifacts WHERE task_id=?").get(t.task_id) as any).content, "", "no document body in the database");
  writeFileSync(r.path, "# Req\nedited by the reviewer");
  assert.equal(wf.getArtifact(t.task_id, "requirement").content, "# Req\nedited by the reviewer");
  assert.equal((wf.getTask(t.task_id).artifacts as any[])[0].path, r.path);
  wf.db.prepare("INSERT INTO stage_artifacts (task_id,stage,version,content,created_at) VALUES (?,?,?,?,?)").run(t.task_id, "design", 1, "legacy design", "2020-01-01");
  const again = new Workflow();
  assert.equal(again.getArtifact(t.task_id, "design").content, "legacy design");
  assert.equal((again.db.prepare("SELECT content FROM stage_artifacts WHERE stage='design' AND task_id=?").get(t.task_id) as any).content, "");
  again.deleteTask(t.task_id);
  assert.equal(existsSync(r.path), false);
});

test("a database created before artifacts were files (content NOT NULL, no default, no file column) still records artifacts", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const { mkdtempSync: mk, readFileSync } = await import("node:fs");
  const old = join(mk(join(tmpdir(), "sdlc-old-")), "old.db");
  const raw = new DatabaseSync(old);
  raw.exec(`CREATE TABLE stage_artifacts (
    id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL, stage TEXT NOT NULL, version INTEGER NOT NULL, content TEXT NOT NULL,
    input_refs_json TEXT, skill_version TEXT, platform TEXT, created_at TEXT NOT NULL, UNIQUE(task_id, stage, version));`);
  raw.close();
  const wf = new Workflow(old);
  const t = wf.createTask({ project_root: "/oldschema", title: "o", source: "adhoc", flags: risky });
  const r = wf.recordArtifact(t.task_id, "requirement", "# written on an old schema");
  assert.equal(readFileSync(r.path, "utf8"), "# written on an old schema");
  assert.equal(wf.getArtifact(t.task_id, "requirement").content, "# written on an old schema");
});

const PLAN_DOC = "# Plan: retry\n\n## Steps\n1. `a.ts` - add retry\n\n## Open Questions\nNone.\n";

function implementing(wf: InstanceType<typeof Workflow>, title: string) {
  const t = wf.createTask({ project_root: "/spec", title, source: "adhoc", flags: risky });
  for (const s of ["requirement", "design"]) wf.recordArtifact(t.task_id, s, s === "requirement" ? REQ : `# ${s}`);
  wf.recordArtifact(t.task_id, "plan", PLAN_DOC);
  wf.transition(t.task_id, "plan", "x");
  wf.approve(t.task_id, "plan", "me");
  wf.transition(t.task_id, "implementation", "go");
  return t.task_id;
}

test("report_spec_wrong sends the task back, records the issue as an open question, voids the plan approval and logs an edge case", () => {
  const wf = new Workflow();
  const id = implementing(wf, "sw1");
  const r = wf.reportSpecWrong(id, "Step 1 adds retry in a.ts but a.ts has no network call", "plan", "grep shows the call lives in b.ts");
  assert.equal(r.returned_to, "plan");
  assert.equal(r.question_id, "Q1");
  assert.equal(wf.getTask(id).stage, "plan");
  const plan = wf.getArtifact(id, "plan");
  assert.equal(plan.version, 2, "a new version, the old one is kept");
  assert.match(plan.content, /\*\*Q1\.\*\* \[Raised during implementation\] Step 1 adds retry/);
  assert.match(plan.content, /Evidence: grep shows the call lives in b\.ts/);
  assert.equal(wf.openQuestions(id, "plan").count, 1);
  assert.match(r.display, /sent back to plan/);
  assert.throws(() => wf.transition(id, "implementation", "again"), /requires human approval/, "the revised plan has to be approved again");
  assert.equal(wf.getTask(id).retry_count, 0, "not counted as a test retry");
  assert.equal(wf.getTask(id).needs_attention, false);
  const edge = wf.db.prepare("SELECT description, decision FROM edge_cases WHERE task_id=?").get(id) as any;
  assert.match(edge.description, /Spec proven wrong during implementation/);
  assert.equal(edge.decision, "Sent back to 'plan'");
  assert.ok((wf.getTask(id).history as any[]).some((h) => h.reason.startsWith("spec_wrong:")));
});

test("report_spec_wrong is capped, only valid while implementing, and only to allowed stages", () => {
  const wf = new Workflow();
  updatePolicy({ max_spec_wrong_returns: 1 });
  const id = implementing(wf, "sw2");
  assert.throws(() => wf.reportSpecWrong(id, "x", "implementation"), /does not allow returning/);
  assert.throws(() => wf.reportSpecWrong(id, "  ", "plan"), /issue is empty/);
  wf.reportSpecWrong(id, "first problem", "plan");
  assert.throws(() => wf.reportSpecWrong(id, "second", "plan"), /applies while implementing or testing/, "now back in plan");
  wf.approve(id, "plan", "me");
  wf.transition(id, "implementation", "go again");
  assert.throws(() => wf.reportSpecWrong(id, "second problem", "plan"), /already sent back 1 time/);
  updatePolicy({ max_spec_wrong_returns: 2 });
  wf.setDispatch(id, "d_00000000", "in-flight");
  assert.throws(() => wf.reportSpecWrong(id, "second problem", "plan"), /still in-flight/);
});

test("report_spec_wrong works from test, and for a light task with no earlier document", () => {
  const wf = new Workflow();
  const t = wf.createTask({ project_root: "/spec", title: "light", source: "adhoc", flags: light });
  assert.equal(t.stage, "implementation");
  wf.transition(t.task_id, "test", "coded");
  const r = wf.reportSpecWrong(t.task_id, "the frozen test asserts a negative balance is allowed", "requirement");
  assert.equal(r.question_id, null, "there is no requirement document to annotate");
  assert.equal(wf.getTask(t.task_id).stage, "requirement");
  assert.match(r.display, /no requirement document yet/);
});

test("a policy.json written before spec_wrong settings existed still validates and gets the defaults", async () => {
  const { PolicySchema } = await import("../plugins/sdlc/workflow/policy.js");
  const { readFileSync } = await import("node:fs");
  const old = JSON.parse(readFileSync(new URL("../../config/policy.default.json", import.meta.url), "utf8"));
  delete old.spec_wrong_return_to; delete old.max_spec_wrong_returns;
  const p = PolicySchema.parse(old);
  assert.deepEqual(p.spec_wrong_return_to, ["requirement", "design", "plan"]);
  assert.equal(p.max_spec_wrong_returns, 2);
  assert.throws(() => PolicySchema.parse({ ...old, spec_wrong_return_to: ["nope"] }));
});

test("children of a task with a breakdown need the breakdown approved first; revising it voids the approval", () => {
  const wf = new Workflow();
  const p = wf.createTask({ project_root: "/bd", title: "big", source: "adhoc", flags: risky });
  const child = () => wf.createTask({ project_root: "/bd", title: "c", source: "adhoc", flags: light, parent_task_id: p.task_id });
  wf.recordArtifact(p.task_id, "breakdown", ["# Breakdown", "## Children", "- **a**"].join("\n"));
  assert.throws(child, /breakdown .* not been approved/);
  wf.approve(p.task_id, "breakdown", "approver-a");
  assert.equal(child().parent_task_id, p.task_id);
  wf.recordArtifact(p.task_id, "breakdown", ["# Breakdown v2", "## Children", "- **a**", "- **b**"].join("\n"));
  assert.throws(child, /not been approved/);
  const w = wf.createTask({ project_root: "/ws", title: "w", source: "adhoc", flags: risky });
  assert.ok(wf.createTask({ project_root: "/ws", title: "c", source: "adhoc", flags: light, parent_task_id: w.task_id }));
});

test("review signal: counts edge cases and exhausted retries per repo, honours the threshold, resets when marked reviewed", async () => {
  const wf = new Workflow();
  updatePolicy({ max_test_retries: 3, edge_case_review_after: 3 });
  const t = wf.createTask({ project_root: "/sig", title: "s", source: "adhoc", flags: light });
  const other = wf.createTask({ project_root: "/elsewhere", title: "o", source: "adhoc", flags: light });
  wf.recordEdgeCase(other.task_id, "d", "x", "y");
  wf.recordEdgeCase(t.task_id, "d1", "x", "y");
  wf.recordEdgeCase(t.task_id, "d2", "x", "y");
  let s = wf.reviewSignal("/sig");
  assert.deepEqual([s.due, s.problems], [false, 2], "another repo's problems do not count");
  wf.recordEdgeCase(t.task_id, "d3", "x", "y");
  s = wf.reviewSignal("/sig/");
  assert.equal(s.due, true);
  assert.match(s.message, /Offer edge-case-review/);

  wf.markReviewed("/sig");
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual([wf.reviewSignal("/sig").due, wf.reviewSignal("/sig").problems], [false, 0]);

  updatePolicy({ max_test_retries: 1, edge_case_review_after: 1 });
  wf.transition(t.task_id, "test", "x");
  wf.transition(t.task_id, "implementation", "fail 1");
  s = wf.reviewSignal("/sig");
  assert.equal(s.retries_exhausted, 1);
  assert.equal(s.due, true);

  updatePolicy({ edge_case_review_after: 0 });
  assert.equal(wf.reviewSignal("/sig").due, false, "0 turns the prompt off");
});

test("base branch: defaults to what the repo has checked out, never to another story's branch; explicit wins; overlaps say whether the bases match", async () => {
  const { execFileSync } = await import("node:child_process");
  const { mkdirSync, writeFileSync } = await import("node:fs");
  writeFileSync(join(process.env.SDLC_DATA_DIR!, "config.json"), "{}");
  const repo = join(tmpdir(), `sdlc-base-${Date.now()}`);
  mkdirSync(repo);
  const git = (...a: string[]) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...a], { cwd: repo, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "dev");
  git("commit", "-q", "--allow-empty", "-m", "init");
  const wf = new Workflow();
  const mk = (title: string, extra: object = {}) => wf.createTask({ project_root: repo, title, source: "adhoc", flags: light, ...extra });

  const a = mk("story A");
  assert.equal(a.base_branch, "dev", "on dev, so story A is based on dev");

  git("checkout", "-q", "-b", a.branch!);
  assert.equal(mk("story C").base_branch, "dev", "not based on story A's branch");

  git("checkout", "-q", "-b", "release", "dev");
  const b = mk("story B");
  assert.equal(b.base_branch, "release");
  assert.equal(mk("story D", { base_branch: "hotfix" }).base_branch, "hotfix", "an explicit base wins");

  assert.equal(wf.setBase(b.task_id, "release-2").base_branch, "release-2");
  assert.throws(() => wf.setBase(b.task_id, "bad name"), /not a valid branch name/);
  assert.throws(() => wf.setBase(b.task_id, "a..b"), /not a valid branch name/);

  wf.setDispatch(a.task_id, "d1", "completed", ["src/x.ts"]);
  wf.setDispatch(b.task_id, "d2", "completed", ["src/x.ts"]);
  const o = wf.fileOverlaps(b.task_id, ["src/x.ts"]);
  assert.equal(o.length, 1);
  assert.equal(o[0].same_base, false, "dev vs release: they only meet if merged into one place later");

  assert.equal(wf.createTask({ project_root: join(tmpdir(), "not-a-repo-xyz"), title: "t", source: "adhoc", flags: light }).base_branch, null);
});

test("change log: small changes are logged, shown in task state, folded later, and removed with the task", () => {
  const wf = new Workflow();
  const t = wf.createTask({ project_root: "/r", title: "cl", source: "adhoc", flags: light });
  assert.equal((wf.getTask(t.task_id) as any).changes, undefined);
  const r = wf.recordChange(t.task_id, "use Appointment Emails instead of Appointment Email", "rename in the migration script");
  wf.recordChange(t.task_id, "also trim the name");
  assert.equal(r.changes.length, 1);
  const st: any = wf.getTask(t.task_id);
  assert.equal(st.changes.length, 2);
  assert.match(st.changes_note, /supersede/);
  assert.throws(() => wf.recordChange(t.task_id, "  "), /must not be empty/);
  wf.foldChanges(t.task_id, "plan v2", [r.id]);
  assert.equal((wf.getTask(t.task_id) as any).changes.length, 1);
  assert.equal(wf.listChanges(t.task_id, true).length, 2);
  wf.deleteTask(t.task_id);
  assert.equal(wf.db.prepare("SELECT COUNT(*) AS n FROM change_requests WHERE task_id=?").get(t.task_id)?.n, 0);
});

const { dispatchDir, metaFile } = await import("../plugins/sdlc/stores/dispatch-store.js");
const { mkdirSync, writeFileSync, readFileSync } = await import("node:fs");
const { dataDir } = await import("../shared/paths.js");
function fakeTriage(id: string, artifact: string | undefined, o: Record<string, unknown> = {}) {
  mkdirSync(dispatchDir(id), { recursive: true });
  writeFileSync(metaFile(id), JSON.stringify({ dispatch_id: id, kind: "analysis", task_id: "triage-x", platform: "fake", project_root: "/r", status: "completed", started_at: new Date().toISOString(), artifact, ...o }));
}
const doc = (n: number, p: "yes" | "no") => `# Triage Analysis: t\n\n## Files Affected\nfiles_affected: ${n}\n- \`a.js\` — x\n\n## Precedent\nhas_precedent: ${p}\n- none found\n`;

test("triage dispatch: measured numbers replace the text guess, both are kept and logged, and a big change goes heavy", () => {
  const wf = new Workflow();
  fakeTriage("d_0000b161", doc(11, "no"));
  const t: any = wf.createTask({ project_root: "/r", title: "small-sounding", source: "adhoc", flags: light, triage_dispatch_id: "d_0000b161" });
  assert.equal(t.stage, "requirement", "text said 1 file with precedent (light); the repo says 11 files, no precedent");
  assert.equal(t.flags.files_affected, 11);
  assert.equal(t.flags.has_precedent, false);
  assert.deepEqual(t.flags.estimated, { files_affected: 1, has_precedent: true });
  assert.equal(t.flags.computed.dispatch_id, "d_0000b161");
  assert.match(t.history[0].reason, /heavy pipeline \(11 files affected \(limit 8\)\); repo analysis 11 files, precedent no, text guess 1 files, precedent yes/);
  const log = readFileSync(join(dataDir(), "triage-log.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).find((l) => l.task_id === t.task_id);
  assert.equal(log.route, "heavy"); assert.equal(log.estimated.files_affected, 1); assert.equal(log.computed.files_affected, 11);
  assert.equal(wf.validTransitions(t.task_id).find((x) => x.stage === "implementation")?.allowed, false);
});

test("triage dispatch: a big-sounding ticket the repo shows to be small and precedented stays light; no precedent at 4+ files is heavy", () => {
  const wf = new Workflow();
  fakeTriage("d_00005a11", doc(3, "yes"));
  const bigText = { ...light, files_affected: 20, has_precedent: false };
  assert.equal(wf.createTask({ project_root: "/r", title: "big-sounding", source: "adhoc", flags: bigText, triage_dispatch_id: "d_00005a11" }).stage, "implementation");
  fakeTriage("d_00000a04", doc(4, "no"));
  assert.equal(wf.createTask({ project_root: "/r", title: "novel", source: "adhoc", flags: light, triage_dispatch_id: "d_00000a04" }).stage, "requirement");
  fakeTriage("d_00000a03", doc(3, "no"));
  assert.equal(wf.createTask({ project_root: "/r", title: "novel small", source: "adhoc", flags: light, triage_dispatch_id: "d_00000a03" }).stage, "implementation");
});

test("text guesses never trigger the size rules, and the thresholds come from policy", () => {
  const wf = new Workflow();
  assert.equal(wf.createTask({ project_root: "/r", title: "g", source: "adhoc", flags: { ...light, files_affected: 50, has_precedent: false } }).stage, "implementation");
  updatePolicy({ triage: { heavy_files_affected: 3 } });
  try {
    fakeTriage("d_00000b0b", doc(3, "yes"));
    assert.equal(wf.createTask({ project_root: "/r", title: "p", source: "adhoc", flags: light, triage_dispatch_id: "d_00000b0b" }).stage, "requirement");
  } finally { updatePolicy({ triage: { heavy_files_affected: 8 } }); }
});

test("triage dispatch: an unusable dispatch is refused with a way forward", () => {
  const wf = new Workflow();
  const make = (id: string) => wf.createTask({ project_root: "/r", title: "u", source: "adhoc", flags: light, triage_dispatch_id: id });
  assert.throws(() => make("d_deadbeef"), /unknown triage dispatch/);
  fakeTriage("d_00000e01", doc(1, "yes"), { status: "in-flight" });
  assert.throws(() => make("d_00000e01"), /in-flight.*without triage_dispatch_id/);
  fakeTriage("d_00000e02", "I looked around and it seems fine.");
  assert.throws(() => make("d_00000e02"), /no readable "files_affected/);
  fakeTriage("d_00000e03", doc(1, "yes"), { kind: "coding" });
  assert.throws(() => make("d_00000e03"), /not a triage analysis/);
  fakeTriage("d_00000e04", doc(1, "yes"), { project_root: "/elsewhere" });
  assert.throws(() => make("d_00000e04"), /not \/r/);
});

{
  const { dispatchDir, metaFile } = await import("../plugins/sdlc/stores/dispatch-store.js");
  const { mkdirSync, writeFileSync } = await import("node:fs");
  const seedReview = (id: string, task_id: string, verdict: "approve" | "changes-requested", findings = "") =>
    { mkdirSync(dispatchDir(id), { recursive: true });
      writeFileSync(metaFile(id), JSON.stringify({ dispatch_id: id, kind: "analysis", task_id, platform: "claude", project_root: "/rv", status: "completed", started_at: new Date().toISOString(), artifact: `## Verdict\n${verdict}\n\n## Findings\n${findings}\n\n## Tests\nok\n` })); };
  const inReview = (title: string) => {
    const wf = new Workflow();
    const t = wf.createTask({ project_root: "/rv", title, source: "adhoc", flags: light });
    wf.transition(t.task_id, "test", "impl done");
    wf.transition(t.task_id, "review", "tests pass");
    return { wf, id: t.task_id };
  };

  test("a review that fails once sends the task back with its findings, and the second review passes", () => {
    updatePolicy({ review_retry_limit: 2 });
    const { wf, id } = inReview("rv1");
    seedReview("d_a0000001", id, "changes-requested", "1. [high] a.ts:10 off-by-one in the loop");
    const r1 = wf.handleReviewResult(id, "d_a0000001");
    assert.equal(r1.action, "retry_coding");
    assert.match((r1 as any).coding_instructions, /off-by-one in the loop/);
    assert.doesNotMatch((r1 as any).coding_instructions, /## Tests/, "only the Findings section is passed on");
    assert.equal(wf.getTask(id).stage, "implementation");
    assert.equal(wf.getTask(id).retry_count, 0, "not a test retry");
    assert.equal(wf.getTask(id).needs_attention, false);
    wf.transition(id, "test", "fixed");
    wf.transition(id, "review", "tests pass");
    seedReview("d_a0000002", id, "approve");
    assert.equal(wf.handleReviewResult(id, "d_a0000002").action, "clean");
    assert.equal(wf.getTask(id).stage, "review");
    assert.deepEqual(wf.reviewHistory(id).map((h) => h.action), ["retry_coding", "clean"]);
    assert.throws(() => wf.handleReviewResult(id, "d_a0000002"), /already handled/);
  });

  test("a review that keeps failing past review_retry_limit parks the task with every review's findings", () => {
    updatePolicy({ review_retry_limit: 2 });
    const { wf, id } = inReview("rv2");
    for (const n of [1, 2]) {
      seedReview(`d_b000000${n}`, id, "changes-requested", `finding number ${n}`);
      const r = wf.handleReviewResult(id, `d_b000000${n}`);
      assert.equal(r.action, "retry_coding");
      if (n === 2) assert.match((r as any).coding_instructions, /EARLIER REVIEW FINDINGS[\s\S]*finding number 1/);
      wf.transition(id, "test", "fixed");
      wf.transition(id, "review", "tests pass");
    }
    seedReview("d_b0000003", id, "changes-requested", "finding number 3");
    const r = wf.handleReviewResult(id, "d_b0000003") as any;
    assert.equal(r.action, "parked");
    assert.equal(wf.getTask(id).stage, "review", "stays in review for the human");
    assert.equal(wf.getTask(id).needs_attention, true);
    for (const n of [1, 2, 3]) assert.match(r.message, new RegExp(`finding number ${n}`));
    assert.equal(r.review_history.length, 3);
  });

  const F = (n: number, grade: string) => `- **F${n} (${grade}, read-only)** \`a.ts:${n}\` - something - Evidence: the diff - Fix: change it`;

  test("a review that asks for changes but grades every finding minor is not sent back, and is not a tier floor", () => {
    updatePolicy({ review_retry_limit: 2 });
    const { wf, id } = inReview("rv-minor");
    seedReview("d_d0000001", id, "changes-requested", `${F(1, "minor")}\n${F(2, "minor")}`);
    const r = wf.handleReviewResult(id, "d_d0000001") as any;
    assert.equal(r.action, "clean");
    assert.deepEqual(r.grades, { blocker: 0, major: 0, minor: 2 });
    assert.match(r.message, /every finding is minor \(0 blocker, 0 major, 2 minor\)/);
    assert.equal(wf.getTask(id).stage, "review");
    assert.equal(wf.reviewHistory(id).filter((c) => c.action === "retry_coding").length, 0);
    assert.equal(wf.reviewHistory(id)[0].verdict, "changes-requested", "the verdict is kept as the reviewer wrote it");
  });

  test("a major or blocker finding, or findings with no grade, still send the task back", () => {
    updatePolicy({ review_retry_limit: 3 });
    for (const [n, findings] of [[1, `${F(1, "minor")}\n${F(2, "major")}`], [2, F(1, "blocker")], [3, "1. [high] a.ts:10 not graded"]] as const) {
      const { wf, id } = inReview(`rv-serious-${n}`);
      seedReview(`d_e000000${n}`, id, "changes-requested", findings);
      const r = wf.handleReviewResult(id, `d_e000000${n}`) as any;
      assert.equal(r.action, "retry_coding", String(n));
      assert.equal(wf.getTask(id).stage, "implementation");
    }
  });

  test("an approve that lists a major finding stays approved but tells the reader to look", () => {
    const { wf, id } = inReview("rv-odd");
    seedReview("d_f0000001", id, "approve", F(1, "major"));
    const r = wf.handleReviewResult(id, "d_f0000001") as any;
    assert.equal(r.action, "clean");
    assert.match(r.message, /says approve but the findings list 0 blocker, 1 major/);
  });

  test("a failed reviewer session or a review without a verdict is not counted", () => {
    updatePolicy({ review_retry_limit: 1 });
    const { wf, id } = inReview("rv3");
    mkdirSync(dispatchDir("d_c0000001"), { recursive: true });
    writeFileSync(metaFile("d_c0000001"), JSON.stringify({ dispatch_id: "d_c0000001", kind: "analysis", task_id: id, platform: "claude", project_root: "/rv", status: "failed", started_at: new Date().toISOString(), error: "boom" }));
    assert.equal(wf.handleReviewResult(id, "d_c0000001").action, "review_failed");
    mkdirSync(dispatchDir("d_c0000002"), { recursive: true });
    writeFileSync(metaFile("d_c0000002"), JSON.stringify({ dispatch_id: "d_c0000002", kind: "analysis", task_id: id, platform: "claude", project_root: "/rv", status: "completed", started_at: new Date().toISOString(), artifact: "looks fine" }));
    assert.equal(wf.handleReviewResult(id, "d_c0000002").action, "no_verdict");
    assert.equal(wf.reviewHistory(id).length, 0);
    assert.equal(wf.getTask(id).stage, "review");
  });
}

test("a GitHub issue task: source github, branch from the issue number, found by #N and not by a bare number", () => {
  const wf = new Workflow();
  const t = wf.createTask({ project_root: "/gh", title: "g", source: "github", flags: light, linked_refs: { github_issue: 9042 } });
  assert.equal(t.source, "github");
  assert.equal(t.branch, "story/issue-9042");
  assert.equal(wf.findTask("#9042").task_id, t.task_id);
  assert.throws(() => wf.findTask("9042"), /no task matches/);
});

test("a database created before github existed accepts github tasks after opening", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const { SCHEMA } = await import("../plugins/sdlc/workflow/schema.js");
  const file = join(process.env.SDLC_DATA_DIR!, "old.db");
  const old = new DatabaseSync(file);
  old.exec(SCHEMA.replace("('jira','github','adhoc')", "('jira','adhoc')"));
  old.close();
  const wf = new Workflow(file);
  const t = wf.createTask({ project_root: "/old", title: "o", source: "github", flags: light, linked_refs: { github_issue: 7 } });
  assert.equal(t.source, "github");
  wf.db.close();
  assert.equal(new Workflow(file).getTask(t.task_id).source, "github");
});
