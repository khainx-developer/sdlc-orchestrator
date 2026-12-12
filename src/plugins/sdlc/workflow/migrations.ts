import { DatabaseSync } from "node:sqlite";
import { SCHEMA } from "./schema.js";

type Column = { name: string; type: string; notnull: number; dflt_value: string | null; pk: number };

const LEGACY_CI_PR_NUMBER = 0;
const LEGACY_CI_STATE = "";
const NO_FAILING_CHECKS = "[]";
const CI_CYCLES_COLUMNS_ADDED_LATER = ["pr_number", "state", "failing"];

const columnsOf = (db: DatabaseSync, table: string) => db.prepare(`PRAGMA table_info(${table})`).all() as Column[];
const tableExists = (db: DatabaseSync, table: string) => db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table) !== undefined;

function emptyValueOf(type: string) {
  return /INT|REAL|NUM/i.test(type) ? "0" : "''";
}

function addableDefinition(column: Column) {
  const fallback = column.notnull ? emptyValueOf(column.type) : null;
  const defaultValue = column.dflt_value ?? fallback;
  return [column.name, column.type, column.notnull ? "NOT NULL" : "", defaultValue === null ? "" : `DEFAULT ${defaultValue}`].filter(Boolean).join(" ");
}

export function addMissingColumns(db: DatabaseSync) {
  const declared = new DatabaseSync(":memory:");
  declared.exec(SCHEMA);
  const tables = declared.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'search_fts%' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[];
  for (const { name: table } of tables) {
    if (!tableExists(db, table)) continue;
    const present = new Set(columnsOf(db, table).map((c) => c.name));
    for (const column of columnsOf(declared, table))
      if (!present.has(column.name) && !column.pk) db.exec(`ALTER TABLE ${table} ADD COLUMN ${addableDefinition(column)}`);
  }
  declared.close();
}

function failingFromLegacyFailures(failures: unknown): string {
  if (typeof failures !== "string" || failures.trim() === "") return NO_FAILING_CHECKS;
  try {
    const parsed = JSON.parse(failures);
    if (Array.isArray(parsed)) return JSON.stringify(parsed.map(String));
  } catch {}
  return JSON.stringify([failures]);
}

export function rebuildLegacyCiCycles(db: DatabaseSync) {
  if (!tableExists(db, "ci_cycles")) return;
  const present = new Set(columnsOf(db, "ci_cycles").map((c) => c.name));
  if (CI_CYCLES_COLUMNS_ADDED_LATER.every((c) => present.has(c)) && !present.has("failures")) return;
  const rows = db.prepare("SELECT * FROM ci_cycles ORDER BY id").all() as any[];
  const insert = () => db.prepare("INSERT INTO ci_cycles_rebuilt (id,task_id,pr_number,head_sha,state,failing,action,created_at) VALUES (?,?,?,?,?,?,?,?)");
  db.exec("BEGIN");
  try {
    db.exec(`CREATE TABLE ci_cycles_rebuilt (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id TEXT NOT NULL REFERENCES tasks(task_id),
      pr_number INTEGER NOT NULL, head_sha TEXT,
      state TEXT NOT NULL, failing TEXT NOT NULL,
      action TEXT NOT NULL, created_at TEXT NOT NULL
    )`);
    const stmt = insert();
    for (const r of rows)
      stmt.run(r.id, r.task_id, r.pr_number ?? LEGACY_CI_PR_NUMBER, r.head_sha ?? null, r.state ?? LEGACY_CI_STATE, r.failing ?? failingFromLegacyFailures(r.failures), r.action, r.created_at);
    db.exec("DROP TABLE ci_cycles; ALTER TABLE ci_cycles_rebuilt RENAME TO ci_cycles");
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

export function migrateOlderTables(db: DatabaseSync) {
  rebuildLegacyCiCycles(db);
  addMissingColumns(db);
}
