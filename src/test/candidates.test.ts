import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "sdlc-cand-"));
process.env.SDLC_DATA_DIR = dir;
process.env.SDLC_CONFIG = join(dir, "config.json");
writeFileSync(process.env.SDLC_CONFIG, JSON.stringify({ default_platform: "x" }));

const { Workflow } = await import("../plugins/sdlc/workflow/service.js");
(await import("./auto-assess.js")).autoAssessAll(Workflow);
const { MAX_PENDING } = await import("../plugins/sdlc/workflow/candidates.js");
const L = await import("../plugins/sdlc/stores/learnings.js");

const flags = { files_affected: 1, reversible: true, breaking: false, has_precedent: false, requirement_clarity: "high" as const };
const ROOT = "D:/work/CandRepo";

test("a candidate is parked, listed with where it is applied, and writes nothing anywhere", () => {
  const wf = new Workflow();
  const t = wf.createTask({ project_root: ROOT, title: "t", source: "adhoc", flags });
  const r = wf.candidates.record({ project_root: ROOT, target: "learning", note: "PROJ tickets never fill Acceptance Criteria", task_id: t.task_id, evidence: "task requirement stage" }) as any;
  assert.equal(r.ok, true);
  const list = wf.candidates.list(ROOT);
  assert.equal(list.count, 1);
  assert.deepEqual(list.by_target, { repo_instruction: 0, knowledge: 0, learning: 1, decision: 0 });
  assert.match(list.candidates[0].apply_with, /write_learning/);
  assert.equal(L.listNotes(ROOT).length, 0, "recording is not applying");
  assert.equal(wf.reviewSignal(ROOT).pending_candidates, 1);
});

test("repeats are refused, also after a dismissal; a learning that already exists is refused", () => {
  const wf = new Workflow();
  const note = "The team squash-merges every PR";
  const first = wf.candidates.record({ project_root: ROOT, target: "learning", note }) as any;
  const again = wf.candidates.record({ project_root: ROOT, target: "learning", note: "the team  squash-merges every PR" }) as any;
  assert.equal(again.duplicate, true);
  assert.equal(again.id, first.id);
  wf.candidates.resolve(first.id, "dismissed", "not true any more");
  const afterNo = wf.candidates.record({ project_root: ROOT, target: "learning", note }) as any;
  assert.equal(afterNo.duplicate, true);
  assert.equal(afterNo.status, "dismissed");
  L.writeLearning("Releases are cut on Thursdays", ROOT);
  assert.equal((wf.candidates.record({ project_root: ROOT, target: "learning", note: "Releases are cut on Thursdays" }) as any).duplicate, true);
  assert.equal((wf.candidates.record({ project_root: ROOT, target: "repo_instruction", note }) as any).duplicate, undefined);
});

test("a near match is recorded but reported as similar", () => {
  const wf = new Workflow();
  const root = "D:/work/Similar";
  wf.candidates.record({ project_root: root, target: "repo_instruction", note: "Integration tests need the docker compose stack running first" });
  const r = wf.candidates.record({ project_root: root, target: "repo_instruction", note: "Integration tests need the docker compose stack to be running" }) as any;
  assert.equal(r.ok, true);
  assert.equal(r.similar.length, 1);
  assert.match(r.similar[0].source, /candidate/);
});

test("resolve closes a candidate once; secrets in a note are redacted; bad input is refused", () => {
  const wf = new Workflow();
  const root = "D:/work/Resolve";
  const r = wf.candidates.record({ project_root: root, target: "knowledge", note: "Payments module owns refunds, password = \"hunter2hunter2\"" }) as any;
  assert.doesNotMatch(wf.candidates.list(root).candidates[0].note, /hunter2hunter2/);
  assert.equal((wf.candidates.resolve(r.id, "applied", "knowledge/payments.md") as any).remaining, 0);
  assert.throws(() => wf.candidates.resolve(r.id, "dismissed"), /already applied/);
  assert.throws(() => wf.candidates.resolve(9999, "applied"), /no memory candidate/);
  assert.throws(() => wf.candidates.record({ project_root: root, target: "policy", note: "x" }), /target must be/);
  assert.throws(() => wf.candidates.record({ project_root: root, target: "learning", note: "  " }), /empty/);
  assert.throws(() => wf.candidates.record({ project_root: root, target: "learning", note: "x".repeat(700) }), /short statement/);
  assert.equal(wf.candidates.list(root).count, 0);
  assert.equal(wf.candidates.list(root, "applied").count, 1);
});

test("the pending list is capped per repo, and a candidate outlives its task", () => {
  const wf = new Workflow();
  const root = "D:/work/Capped";
  const t = wf.createTask({ project_root: root, title: "c", source: "adhoc", flags });
  for (let i = 0; i < MAX_PENDING; i++) wf.candidates.record({ project_root: root, target: "knowledge", note: `distinct-${i} alpha${i} beta${i}`, task_id: t.task_id });
  assert.throws(() => wf.candidates.record({ project_root: root, target: "knowledge", note: "one more entirely different statement" }), /cap/);
  wf.deleteTask(t.task_id);
  assert.equal(wf.candidates.list(root).count, MAX_PENDING);
});

import { mkdirSync } from "node:fs";

const repoWith = (name: string, claude: string) => {
  const r = join(dir, name);
  mkdirSync(r, { recursive: true });
  writeFileSync(join(r, "CLAUDE.md"), claude);
  return r;
};

test("an add that the repo's instructions already say is refused", () => {
  const wf = new Workflow();
  const repo = repoWith("has-instructions", "# Rules\n- Always run the integration tests with the docker compose stack running first.\n");
  const r = wf.candidates.record({ project_root: repo, target: "learning", note: "Integration tests need the docker compose stack running first, always run them that way" }) as any;
  assert.equal(r.duplicate, true);
  assert.match(r.message, /CLAUDE\.md:2/);
  assert.equal(wf.candidates.list(repo).count, 0);
  assert.equal((wf.candidates.record({ project_root: repo, target: "learning", note: "Deploys go out on Thursday evenings only" }) as any).ok, true);
});

test("remove and migrate need their source, evidence and a stronger destination", () => {
  const wf = new Workflow();
  const root = "D:/work/Kinds";
  assert.throws(() => wf.candidates.record({ project_root: root, action: "remove", target: "learning", note: "dup", evidence: "same as CLAUDE.md:3" }), /source_ref/);
  assert.throws(() => wf.candidates.record({ project_root: root, action: "remove", target: "learning", note: "dup", source_ref: "1" }), /evidence/);
  assert.throws(() => wf.candidates.record({ project_root: root, action: "migrate", target: "repo_instruction", note: "x y z", source_ref: "1", evidence: "share" }), /source_layer/);
  assert.throws(() => wf.candidates.record({ project_root: root, action: "migrate", target: "learning", source_layer: "knowledge", note: "x y z", source_ref: "a.md:1", evidence: "share" }), /stronger layer/);
  assert.throws(() => wf.candidates.record({ project_root: root, action: "add", target: "learning", note: "x y z", source_ref: "1" }), /only for remove and migrate/);
  const rm = wf.candidates.record({ project_root: root, action: "remove", target: "learning", note: "redundant", source_ref: "Releases are cut on Thursdays", evidence: "same as CLAUDE.md:3" }) as any;
  const again = wf.candidates.record({ project_root: root, action: "remove", target: "learning", note: "other words", source_ref: "Releases are cut on Thursdays", evidence: "again" }) as any;
  assert.equal(again.id, rm.id, "the same removal is one candidate");
  const list = wf.candidates.list(root);
  assert.deepEqual(list.by_action, { add: 0, remove: 1, migrate: 0 });
  assert.match(list.candidates[0].apply_with, /remove_learning/);
});

test("a migration to the repo cannot be closed until the repo's files hold the text", () => {
  const wf = new Workflow();
  const repo = repoWith("migrate-target", "# Rules\n- Keep controllers thin and put logic in services.\n");
  const text = "Public endpoints must return problem details JSON for every error response";
  const m = wf.candidates.record({ project_root: repo, action: "migrate", target: "repo_instruction", source_layer: "learning", source_ref: text, note: text, evidence: "the team wants it shared" }) as any;
  assert.match(wf.candidates.list(repo).candidates[0].apply_with, /only after the human says it is committed/);
  assert.throws(() => wf.candidates.resolve(m.id, "applied"), /do not hold this text yet/);
  writeFileSync(join(repo, "CLAUDE.md"), `# Rules\n- Keep controllers thin and put logic in services.\n- ${text}.\n`);
  assert.equal((wf.candidates.resolve(m.id, "applied", "CLAUDE.md") as any).status, "applied");
  const other = wf.candidates.record({ project_root: repo, action: "migrate", target: "repo_instruction", source_layer: "knowledge", source_ref: "arch.md:4", note: "Handlers are registered through the module initialiser only", evidence: "share" }) as any;
  assert.equal((wf.candidates.resolve(other.id, "applied", "reworded on commit", true) as any).status, "applied");
  const skipped = wf.candidates.record({ project_root: repo, action: "migrate", target: "repo_instruction", source_layer: "learning", source_ref: "n", note: "Another migrated statement about repositories and caching layers", evidence: "share" }) as any;
  assert.equal((wf.candidates.resolve(skipped.id, "dismissed") as any).status, "dismissed", "skipping needs no check");
});
