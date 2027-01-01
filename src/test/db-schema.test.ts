import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.SDLC_DATA_DIR = mkdtempSync(join(tmpdir(), "sdlc-dbs-"));
const { Workflow } = await import("../plugins/sdlc/workflow/service.js");
const { FeatureOffError } = await import("../plugins/sdlc/workflow/features.js");
const { diffSchema } = await import("../plugins/sdlc/workflow/db-schema.js");
const { readKnowledgeDocument } = await import("../plugins/sdlc/stores/knowledge-storage.js");

const ROOT = mkdtempSync(join(tmpdir(), "dbs-repo-")).replaceAll("\\", "/");
const cfgFile = join(process.env.SDLC_DATA_DIR!, "config.json");
const config = (project: object = {}) => writeFileSync(cfgFile, JSON.stringify({ default_platform: "claude", platforms: {}, projects: { [ROOT]: project } }));
const on = () => config({ features: { db_schema: true } });

const report = (extra: object = {}, tables?: object[]) => ({
  database: "Shop", engine: "postgres", read_with: "postgres-mcp",
  tables: tables ?? [
    { schema: "public", name: "orders", columns: [{ name: "id", type: "int", primary_key: true, nullable: false }, { name: "customer_id", type: "int" }], foreign_keys: [{ columns: ["customer_id"], references_table: "customers", references_columns: ["id"] }], indexes: [{ name: "ix_orders_customer", columns: ["customer_id"] }] },
    { schema: "public", name: "customers", columns: [{ name: "id", type: "int", primary_key: true }, { name: "email", type: "text" }] },
  ],
  ...extra,
});

test("with db_schema off every tool is refused", () => {
  config();
  const wf = new Workflow();
  assert.throws(() => wf.dbSchema.report(ROOT, report()), FeatureOffError);
  assert.throws(() => wf.dbSchema.list(ROOT), FeatureOffError);
});

test("a report that carries row data, samples or unknown fields is refused", () => {
  on();
  const wf = new Workflow();
  assert.throws(() => wf.dbSchema.report(ROOT, report({ rows: [{ id: 1 }] })), /structure only/);
  const t = [{ name: "users", columns: [{ name: "email", type: "text", sample: "a@b.c" }] }];
  assert.throws(() => wf.dbSchema.report(ROOT, report({}, t)), /unknown field\(s\) sample/);
  assert.throws(() => wf.dbSchema.report(ROOT, report({ engine: "oracle" })), /refused/);
  assert.throws(() => wf.dbSchema.report(ROOT, report({}, [{ name: "t", columns: [{ name: "c", type: "x".repeat(500) }] }])), /refused/);
});

test("a report is a proposal: nothing is written until it is approved, then the page is saved", () => {
  on();
  const wf = new Workflow();
  const r: any = wf.dbSchema.report(ROOT, report());
  assert.equal(r.page, "db-shop.md");
  assert.equal(r.tables, 2);
  assert.match(r.preview, /Type: database-schema/);
  assert.match(r.preview, /### public\.orders/);
  assert.throws(() => readKnowledgeDocument(ROOT, "db-shop.md"), "not written by a report");
  assert.equal((wf.dbSchema.list(ROOT) as any).pending.length, 1);
  const a: any = wf.dbSchema.approve(r.proposal_id);
  assert.equal(a.overwrote, false);
  assert.match(readKnowledgeDocument(ROOT, "db-shop.md").content, /Foreign keys: .*customers/);
  assert.throws(() => wf.dbSchema.approve(r.proposal_id), /already applied/);
  const l: any = wf.dbSchema.list(ROOT);
  assert.equal(l.pending.length, 0);
  assert.deepEqual([l.pages[0].page, l.pages[0].stale], ["db-shop.md", false]);
});

test("a second report shows what changed, replaces the pending one, and an approval replaces the saved page", () => {
  on();
  const wf = new Workflow();
  const first: any = wf.dbSchema.report(ROOT, report());
  wf.dbSchema.approve(first.proposal_id);
  const t = [
    { schema: "public", name: "orders", columns: [{ name: "id", type: "int", primary_key: true }, { name: "customer_id", type: "int" }, { name: "total", type: "numeric" }] },
    { schema: "public", name: "invoices", columns: [{ name: "id", type: "int" }] },
  ];
  const a: any = wf.dbSchema.report(ROOT, report({}, t));
  const b: any = wf.dbSchema.report(ROOT, report({}, t));
  assert.equal(a.replaces_saved_page, true);
  assert.deepEqual([b.changes.added, b.changes.removed, b.changes.changed], [["public.invoices"], ["public.customers"], ["public.orders"]]);
  assert.equal((wf.dbSchema.list(ROOT) as any).pending.length, 1, "the newer report replaced the older pending one");
  assert.throws(() => wf.dbSchema.approve(a.proposal_id), /already dismissed/);
  assert.equal((wf.dbSchema.approve(b.proposal_id) as any).overwrote, true);
  assert.match(readKnowledgeDocument(ROOT, "db-shop.md").content, /invoices/);
  const c: any = wf.dbSchema.report(ROOT, report({}, t));
  assert.equal((wf.dbSchema.dismiss(c.proposal_id) as any).status, "dismissed");
  assert.equal((wf.dbSchema.list(ROOT) as any).pending.length, 0);
});

test("a connection string in a comment is redacted before it is stored", () => {
  on();
  const wf = new Workflow();
  const secret = "pass" + "word123456";
  const t = [{ name: "cfg", columns: [{ name: "v", type: "text", comment: `see postgres://admin:${secret}@db.example.com/shop` }] }];
  const r: any = wf.dbSchema.report(ROOT, report({ database: "Cfg" }, t));
  assert.ok(!r.preview.includes(secret));
  wf.dbSchema.approve(r.proposal_id);
  assert.ok(!readKnowledgeDocument(ROOT, "db-cfg.md").content.includes(secret));
});

test("an autonomous run never saves the page; the human does, after the run", () => {
  on();
  const wf = new Workflow();
  const r: any = wf.dbSchema.report(ROOT, report({ database: "Auto" }));
  wf.db.prepare("INSERT INTO autonomy_runs (run_id, project_root, started_at, max_dispatches, status) VALUES ('run1', ?, ?, 5, 'active')").run(ROOT.toLowerCase() === ROOT ? ROOT : ROOT, new Date().toISOString());
  assert.throws(() => wf.dbSchema.approve(r.proposal_id), /autonomous run is active/);
  wf.db.prepare("UPDATE autonomy_runs SET status='stopped' WHERE run_id='run1'").run();
  assert.equal((wf.dbSchema.approve(r.proposal_id) as any).ok, true);
});

const startRun = (wf: InstanceType<typeof Workflow>, run_id: string) =>
  wf.db.prepare("INSERT INTO autonomy_runs (run_id, project_root, started_at, max_dispatches, status) SELECT ?, project_root, ?, 5, 'active' FROM db_schema_proposals LIMIT 1").run(run_id, new Date().toISOString());
const proposalStatus = (wf: InstanceType<typeof Workflow>, id: number) =>
  (wf.db.prepare("SELECT status FROM db_schema_proposals WHERE id=?").get(id) as { status: string }).status;
const proposalOfTask = (wf: InstanceType<typeof Workflow>, database: string) => {
  const { task_id } = wf.createTask({ project_root: ROOT, title: database, source: "adhoc", flags: { files_affected: 1, reversible: true, breaking: false, has_precedent: false, requirement_clarity: "high" as const } });
  const { proposal_id, page } = wf.dbSchema.report(ROOT, report({ database }), task_id);
  return { task_id, proposal_id, page };
};

test("a proposal is approved after its task is deleted", () => {
  on();
  const wf = new Workflow();
  const p = proposalOfTask(wf, "Orphan");
  wf.deleteTask(p.task_id);
  assert.equal(wf.dbSchema.approve(p.proposal_id).page, p.page);
  assert.match(readKnowledgeDocument(ROOT, p.page).content, /### public\.orders/);
  assert.equal(proposalStatus(wf, p.proposal_id), "applied");
});

test("a proposal whose task is deleted is still refused while an autonomous run is active", () => {
  on();
  const wf = new Workflow();
  const p = proposalOfTask(wf, "OrphanRun");
  wf.deleteTask(p.task_id);
  startRun(wf, "run2");
  try {
    assert.throws(() => wf.dbSchema.approve(p.proposal_id), /autonomous run is active/);
    assert.equal(proposalStatus(wf, p.proposal_id), "pending");
    assert.throws(() => readKnowledgeDocument(ROOT, p.page));
  } finally {
    wf.autonomy.stopRun("run2");
  }
});

test("a proposal of an existing autonomous task is refused even with no active run", () => {
  on();
  const wf = new Workflow();
  const p = proposalOfTask(wf, "AutoTask");
  startRun(wf, "run3");
  wf.autonomy.enroll(p.task_id, "run3");
  wf.autonomy.stopRun("run3");
  assert.throws(() => wf.dbSchema.approve(p.proposal_id), /only on the human's say-so/);
  assert.equal(proposalStatus(wf, p.proposal_id), "pending");
  assert.throws(() => readKnowledgeDocument(ROOT, p.page));
});

test("the table diff compares blocks by table name", () => {
  const page = (b: string) => `# x\n\n## Tables (1)\n\n### t\n${b}\n\n## Views (0)\n`;
  assert.deepEqual(diffSchema(page("- a"), page("- a")), { added: [], removed: [], changed: [], unchanged: 1 });
  assert.deepEqual(diffSchema(page("- a"), page("- b")).changed, ["t"]);
});
