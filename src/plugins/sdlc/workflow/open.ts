import type { DatabaseSync } from "node:sqlite";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { normRoot } from "../../../shared/paths.js";
import { SCHEMA } from "./schema.js";
import { migrateOlderTables } from "./migrations.js";
import { artifactRel, artifactAbs } from "./artifact-paths.js";

function widenCheck(db: DatabaseSync, a: { table: string; before: string; after: string; index: string }): void {
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?").get(a.table) as { sql: string };
  if (!row.sql.includes(a.before)) return;
  const rebuilt = row.sql.replace(a.before, a.after).replace(new RegExp(`^CREATE TABLE (IF NOT EXISTS )?"?${a.table}"?`, "i"), `CREATE TABLE ${a.table}_new`);
  db.exec("PRAGMA foreign_keys=OFF");
  try {
    db.exec("BEGIN");
    db.exec(`${rebuilt}; INSERT INTO ${a.table}_new SELECT * FROM ${a.table}; DROP TABLE ${a.table}; ALTER TABLE ${a.table}_new RENAME TO ${a.table}; ${a.index}`);
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  } finally {
    db.exec("PRAGMA foreign_keys=ON");
  }
}

export function allowGithubSource(db: DatabaseSync): void {
  widenCheck(db, { table: "tasks", before: "('jira','adhoc')", after: "('jira','github','adhoc')", index: "CREATE INDEX IF NOT EXISTS idx_tasks_repo_stage ON tasks(project_root, stage)" });
}

export function allowDecisionCandidates(db: DatabaseSync): void {
  widenCheck(db, {
    table: "memory_candidates", before: "('repo_instruction','knowledge','learning')", after: "('repo_instruction','knowledge','learning','decision')",
    index: "CREATE INDEX IF NOT EXISTS idx_memory_candidates_repo ON memory_candidates(project_root, status)",
  });
}

export function migrateArtifactsToFiles(db: DatabaseSync): void {
  const cols = db.prepare("PRAGMA table_info(stage_artifacts)").all() as { name: string }[];
  if (!cols.some((c) => c.name === "file")) db.exec("ALTER TABLE stage_artifacts ADD COLUMN file TEXT");
  const legacy = db.prepare("SELECT id, task_id, stage, version, content FROM stage_artifacts WHERE file IS NULL").all() as any[];
  for (const r of legacy) {
    const rel = artifactRel(r.task_id, r.stage, r.version);
    mkdirSync(dirname(artifactAbs(rel)), { recursive: true });
    writeFileSync(artifactAbs(rel), r.content);
    db.prepare("UPDATE stage_artifacts SET file=?, content='' WHERE id=?").run(rel, r.id);
  }
}

const TASK_COLUMNS = [["autonomous", "INTEGER DEFAULT 0"], ["run_id", "TEXT"], ["parked_reason", "TEXT"], ["parked_at", "TEXT"], ["kind", "TEXT DEFAULT 'feature'"], ["hotfix", "INTEGER DEFAULT 0"], ["repro_dispatch_id", "TEXT"], ["repro_waived_reason", "TEXT"], ["root_cause", "TEXT"], ["route", "TEXT"], ["route_reasons_json", "TEXT"], ["route_source", "TEXT"]] as const;

export function prepareDatabase(db: DatabaseSync): void {
  db.exec("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;");
  migrateOlderTables(db);
  db.exec(SCHEMA);
  migrateArtifactsToFiles(db);
  allowGithubSource(db);
  allowDecisionCandidates(db);
  const taskCols = db.prepare("PRAGMA table_info(tasks)").all() as { name: string }[];
  if (!taskCols.some((c) => c.name === "base_branch")) db.exec("ALTER TABLE tasks ADD COLUMN base_branch TEXT");
  for (const [col, ddl] of TASK_COLUMNS)
    if (!taskCols.some((c) => c.name === col)) db.exec(`ALTER TABLE tasks ADD COLUMN ${col} ${ddl}`);
}

export function normaliseRoots(db: DatabaseSync): void {
  for (const table of ["tasks", "search_fts"]) {
    const roots = db.prepare(`SELECT DISTINCT project_root AS r FROM ${table}`).all() as { r: string }[];
    for (const { r } of roots) if (r !== normRoot(r)) db.prepare(`UPDATE ${table} SET project_root=? WHERE project_root=?`).run(normRoot(r), r);
  }
}
