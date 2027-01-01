export const SCHEMA = `
CREATE TABLE IF NOT EXISTS tasks (
  task_id TEXT PRIMARY KEY,
  project_root TEXT NOT NULL,
  parent_task_id TEXT REFERENCES tasks(task_id),
  title TEXT NOT NULL,
  description TEXT,
  source TEXT NOT NULL CHECK (source IN ('jira','github','adhoc')),
  stage TEXT NOT NULL,
  stage_entered_at TEXT NOT NULL,
  flags_json TEXT NOT NULL,
  linked_refs_json TEXT,
  related_repos_json TEXT,
  coordinated_release INTEGER DEFAULT 0,
  needs_attention INTEGER DEFAULT 0,
  retry_count INTEGER DEFAULT 0,
  dispatch_id TEXT,
  dispatch_status TEXT CHECK (dispatch_status IN ('in-flight','completed','failed')),
  target_files_json TEXT,
  base_branch TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tasks_repo_stage ON tasks(project_root, stage);
CREATE TABLE IF NOT EXISTS transitions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL REFERENCES tasks(task_id),
  from_stage TEXT, to_stage TEXT, reason TEXT, policy_version TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS stage_artifacts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL REFERENCES tasks(task_id),
  stage TEXT NOT NULL, version INTEGER NOT NULL,
  content TEXT NOT NULL DEFAULT '', -- legacy rows only; new artifacts live in file (relative to the data dir)
  file TEXT,
  input_refs_json TEXT, skill_version TEXT, platform TEXT, created_at TEXT NOT NULL,
  UNIQUE(task_id, stage, version)
);
CREATE TABLE IF NOT EXISTS edge_cases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL REFERENCES tasks(task_id),
  description TEXT, decision TEXT, reasoning TEXT, created_at TEXT NOT NULL
);
-- things worth remembering that the agent noticed during a task, waiting for the human to approve or dismiss (see candidates.ts)
CREATE TABLE IF NOT EXISTS memory_candidates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_root TEXT NOT NULL,
  task_id TEXT, -- no foreign key: a candidate outlives the task it came from
  action TEXT NOT NULL DEFAULT 'add', -- add | remove | migrate
  target TEXT NOT NULL CHECK (target IN ('repo_instruction','knowledge','learning','decision')), -- where it is added or moved to; for remove, the layer it is removed from
  source_layer TEXT, source_ref TEXT, -- remove and migrate: where the content lives now
  note TEXT NOT NULL, evidence TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','applied','dismissed')),
  resolution TEXT, created_at TEXT NOT NULL, resolved_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_memory_candidates_repo ON memory_candidates(project_root, status);
CREATE TABLE IF NOT EXISTS change_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL REFERENCES tasks(task_id),
  stage TEXT, request TEXT NOT NULL, affects TEXT, status TEXT NOT NULL DEFAULT 'active',
  folded_into TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS approvals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL REFERENCES tasks(task_id),
  stage TEXT NOT NULL, approved_by TEXT, created_at TEXT NOT NULL, artifact_version INTEGER
);
CREATE TABLE IF NOT EXISTS search_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  query TEXT NOT NULL, project_root TEXT, hits INTEGER NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS review_marks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_root TEXT NOT NULL, created_at TEXT NOT NULL
);
-- one row per AI review result handled by handleReviewResult: the history a human sees when the retry cap parks the task
CREATE TABLE IF NOT EXISTS review_cycles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL REFERENCES tasks(task_id),
  review_dispatch_id TEXT NOT NULL,
  verdict TEXT NOT NULL, findings TEXT NOT NULL,
  action TEXT NOT NULL, created_at TEXT NOT NULL,
  UNIQUE(task_id, review_dispatch_id)
);
-- one row per settled CI report of a task in review (handle_ci_result); pending polls are not stored
CREATE TABLE IF NOT EXISTS ci_cycles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL REFERENCES tasks(task_id),
  pr_number INTEGER NOT NULL, head_sha TEXT,
  state TEXT NOT NULL, failing TEXT NOT NULL,
  action TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ci_cycles_task ON ci_cycles(task_id);
-- PR feedback (review comments, Sonar issues) the agent reported for a task in review, and the replies drafted for comments (pr-feedback.ts)
CREATE TABLE IF NOT EXISTS pr_feedback_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL REFERENCES tasks(task_id),
  source TEXT NOT NULL CHECK (source IN ('comment','sonar')),
  ext_id TEXT NOT NULL, author TEXT, trust TEXT, type TEXT, severity TEXT, file TEXT, line INTEGER,
  text TEXT NOT NULL,
  status TEXT NOT NULL, round INTEGER,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  UNIQUE(task_id, source, ext_id)
);
CREATE TABLE IF NOT EXISTS pr_feedback_replies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL REFERENCES tasks(task_id),
  item_id INTEGER NOT NULL REFERENCES pr_feedback_items(id),
  text TEXT NOT NULL, hash TEXT NOT NULL,
  status TEXT NOT NULL, url TEXT, posted_hash TEXT, created_at TEXT NOT NULL
);
-- the human overruled a document gate (requirement quality, test levels) for one version of that stage's document; a revision voids it
CREATE TABLE IF NOT EXISTS gate_waivers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL REFERENCES tasks(task_id),
  gate TEXT NOT NULL, version INTEGER NOT NULL, reason TEXT NOT NULL, created_at TEXT NOT NULL
);
-- one row per lesson-mining session started (or refused, dispatch_id null) for a task; a newer correction makes another one due (lessons.ts)
CREATE TABLE IF NOT EXISTS lesson_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL REFERENCES tasks(task_id),
  dispatch_id TEXT, created_at TEXT NOT NULL
);
-- database structure the agent reported (db-schema.ts): a proposed knowledge page, written to the knowledge store only when the human approves
CREATE TABLE IF NOT EXISTS db_schema_proposals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_root TEXT NOT NULL, task_id TEXT,
  database TEXT NOT NULL, engine TEXT NOT NULL, path TEXT NOT NULL,
  content TEXT NOT NULL, summary_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','applied','dismissed')),
  resolution TEXT, created_at TEXT NOT NULL, resolved_at TEXT
);
-- one row per proposed deploy of a done task to one environment at one commit (deploy.ts); a rollback is a proposal of the same shape
CREATE TABLE IF NOT EXISTS deployments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL REFERENCES tasks(task_id),
  project_root TEXT NOT NULL, environment TEXT NOT NULL, commit_sha TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'deploy' CHECK (kind IN ('deploy','rollback')),
  payload_json TEXT NOT NULL, payload_hash TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'proposed' CHECK (state IN ('proposed','approved','started','passed','unverified','failed','cancelled')),
  approved_by TEXT, approved_at TEXT, run_url TEXT, result_json TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_deployments_task ON deployments(task_id);
CREATE TABLE IF NOT EXISTS autonomy_runs (
  run_id TEXT PRIMARY KEY,
  project_root TEXT NOT NULL,
  started_at TEXT NOT NULL,
  deadline TEXT,
  max_dispatches INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','stopped','finished')),
  ended_at TEXT,
  end_reason TEXT,
  deleted_dispatches INTEGER NOT NULL DEFAULT 0,
  deleted_turns INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS autonomy_run_dispatches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL, task_id TEXT NOT NULL, dispatch_id TEXT NOT NULL,
  UNIQUE (run_id, dispatch_id)
);
CREATE INDEX IF NOT EXISTS idx_autonomy_run_dispatches_task ON autonomy_run_dispatches(task_id);
-- every decision, approval, park and runner tick of an unattended run: the source of the morning report
CREATE TABLE IF NOT EXISTS autonomy_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT, task_id TEXT,
  kind TEXT NOT NULL, summary TEXT NOT NULL, detail TEXT, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_autonomy_log_task ON autonomy_log(task_id, kind);
CREATE VIRTUAL TABLE IF NOT EXISTS search_fts USING fts5(kind UNINDEXED, task_id UNINDEXED, project_root UNINDEXED, stage UNINDEXED, text);
`;
