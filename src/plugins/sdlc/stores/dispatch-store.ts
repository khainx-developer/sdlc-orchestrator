import { existsSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { dataDir } from "../../../shared/paths.js";
import { writeFileAtomic } from "../../../shared/fs-safe.js";
import { parseDispatchFile, toExecutionRecord } from "./dispatch-record.js";

export const dispatchDir = (id: string) => join(dataDir(), "dispatches", id);
export const metaFile = (id: string) => join(dispatchDir(id), "meta.json");

export interface DispatchUsage {
  source: "reported" | "estimated";
  input_tokens: number;
  output_tokens: number;
  cost_usd?: number;
}

export type DispatchStatus = "in-flight" | "waiting_for_developer" | "paused" | "completed" | "failed";

export const isRunning = (s: DispatchStatus): boolean =>
  s === "in-flight" || s === "waiting_for_developer" || s === "paused";

export interface VerifyMeta {
  url: string;
  headed: boolean;
  criteria: string[];
  requirement_version: number;
  evidence_dir: string;
  profile_label: string;
  handover_count: number;
  handover_timeout_minutes: number;
}

export interface DispatchMeta {
  dispatch_id: string;
  idempotency_key?: string;
  plugin_id?: string;
  request_metadata?: Record<string, unknown>;
  kind: "analysis" | "coding" | "test-authoring" | "e2e" | "test" | "verify" | "generic";
  task_id: string;
  platform: string;
  model?: string;
  model_source?: string;
  project_root: string;
  status: DispatchStatus;
  pid?: number;
  pid_started_at?: string;
  owner_pid?: number;
  owner_started_at?: string;
  started_at: string;
  queued?: boolean;
  queued_at?: string;
  queue_wait_ms?: number;
  finished_at?: string;
  last_activity_at?: string;
  output_bytes?: number;
  progress_tail?: string;
  duration_ms?: number;
  skill_version?: string;
  branch?: string;
  worktree?: string;
  output?: string;
  artifact?: string;
  exit_code?: number | null;
  error?: string;
  stderr_tail?: string;
  files_changed?: string[];
  read_only_violation?: string[];
  success?: boolean;
  needs_clarification?: boolean;
  question?: string | null;
  pr_number?: number | null;
  summary?: string;
  passed?: boolean;
  prompt_chars?: number;
  repo_instructions?: "native" | "injected" | "none";
  redacted?: Record<string, number>;
  secrets_in_output?: Record<string, number>;
  secrets_in_files?: Record<string, Record<string, number>>;
  restrictions?: { applied: string[]; not_enforced: string[] };
  runtime_enforcement?: string[];
  usage?: DispatchUsage;
  budget_warning?: string;
  files_touched?: string[];
  spec_wrong?: boolean;
  spec_issue?: string | null;
  scope_violation?: string[];
  scope_check?: "warn" | "fail";
  sparse_widened?: string[];
  sparse_widen_error?: string;
  frozen_files?: string[];
  frozen_test_violation?: string[];
  frozen_backup?: string;
  e2e_files?: string[];
  e2e_command?: string;
  e2e_passed?: boolean;
  e2e_exit_code?: number | null;
  e2e_output?: string;
  verdict?: "red" | "vacuous" | "broken";
  rate_limited?: boolean;
  superseded_by?: string;
  rotated_from?: RotationAttempt[];
  rotation_skipped?: string;
  rotation_error?: string;
  waiting_reason?: string;
  waiting_since?: string;
  waited_ms?: number;
  verify?: VerifyMeta;
}

export interface RotationAttempt {
  dispatch_id: string;
  platform: string;
  model?: string;
  reason: string;
}

export function frozenFilesFrom(task_id: string, dispatch_id: string): string[] {
  const m = readDispatchMeta(dispatch_id);
  if (m.kind !== "test-authoring") throw new Error(`dispatch ${dispatch_id} is a ${m.kind} dispatch, not test-authoring`);
  if (m.task_id !== task_id) throw new Error(`dispatch ${dispatch_id} belongs to task ${m.task_id}, not ${task_id}`);
  if (m.status !== "completed") throw new Error(`dispatch ${dispatch_id} is ${m.status}${m.error ? `: ${m.error}` : ""}; there are no tests to freeze yet`);
  if (!m.frozen_files?.length) throw new Error(`dispatch ${dispatch_id} wrote no test files`);
  return m.frozen_files;
}

export function readDispatchRecord(id: string): DispatchMeta {
  if (!/^d_[0-9a-f]{8}$/.test(id)) throw new Error("invalid dispatch_id");
  if (!existsSync(metaFile(id))) throw new Error(`unknown dispatch_id '${id}'`);
  return parseDispatchFile(JSON.parse(readFileSync(metaFile(id), "utf8")));
}

export function writeDispatchRecord(m: DispatchMeta): void {
  writeFileAtomic(metaFile(m.dispatch_id), JSON.stringify(toExecutionRecord(m), null, 2));
}

const RECENT_MS = 2000;
const scanned = new Map<string, { stamp: string; meta: DispatchMeta }>();

function scanOne(id: string): DispatchMeta | null {
  try {
    const file = metaFile(id);
    const st = statSync(file);
    const stamp = `${st.mtimeMs}:${st.size}`;
    const hit = scanned.get(id);
    if (hit && hit.stamp === stamp) return { ...hit.meta };
    const meta = parseDispatchFile(JSON.parse(readFileSync(file, "utf8")));
    if (Date.now() - st.mtimeMs > RECENT_MS) scanned.set(id, { stamp, meta });
    else scanned.delete(id);
    return { ...meta };
  } catch {
    scanned.delete(id);
    return null;
  }
}

function scanAll(): DispatchMeta[] {
  const root = join(dataDir(), "dispatches");
  if (!existsSync(root)) return [];
  const ids = readdirSync(root);
  const present = new Set(ids);
  for (const id of scanned.keys()) if (!present.has(id)) scanned.delete(id);
  const out: DispatchMeta[] = [];
  for (const id of ids) {
    const m = scanOne(id);
    if (m) out.push(m);
  }
  return out;
}

export function dispatchesSince(since: string, taskIds: string[]): DispatchMeta[] {
  if (!taskIds.length) return [];
  const want = new Set(taskIds);
  return scanAll().filter((m) => want.has(m.task_id) && m.started_at >= since);
}

export function allDispatches(): DispatchMeta[] {
  return scanAll();
}

export function latestDispatch(task_id: string, kind: DispatchMeta["kind"]): DispatchMeta | null {
  let best: DispatchMeta | null = null;
  for (const m of scanAll()) {
    if (m.task_id !== task_id || m.kind !== kind || isRunning(m.status)) continue;
    if (!best || (m.finished_at ?? "") > (best.finished_at ?? "")) best = m;
  }
  return best;
}

const MAX_ROTATIONS = 10;

export function readDispatchMeta(id: string): DispatchMeta {
  let m = readDispatchRecord(id);
  for (let i = 0; i < MAX_ROTATIONS && m.superseded_by && existsSync(metaFile(m.superseded_by)); i++) m = readDispatchRecord(m.superseded_by);
  return m;
}

export function completedArtifact(task_id: string, dispatch_id: string, stage: string): { content: string; skill_version?: string; platform: string } {
  const m = readDispatchMeta(dispatch_id);
  if (stage === "verification") {
    if (m.kind !== "verify") throw new Error(`dispatch ${dispatch_id} is a ${m.kind} dispatch; the verification stage takes only a verify dispatch`);
  } else if (m.kind !== "analysis") throw new Error(`dispatch ${dispatch_id} is a ${m.kind} dispatch; only analysis dispatches produce artifacts`);
  if (m.task_id !== task_id) throw new Error(`dispatch ${dispatch_id} belongs to task ${m.task_id}, not ${task_id}`);
  if (m.status !== "completed") throw new Error(`dispatch ${dispatch_id} is ${m.status}${m.error ? `: ${m.error}` : ""}; nothing to store`);
  if (!m.artifact?.trim()) throw new Error(`dispatch ${dispatch_id} produced no artifact`);
  return { content: m.artifact, skill_version: m.skill_version, platform: m.platform };
}

export function pruneDispatches(days: number, dryRun = false, beforeDelete?: (records: DispatchMeta[]) => void): { removed: string[]; kept: number } {
  const root = join(dataDir(), "dispatches");
  const removed: string[] = [];
  const expired: { id: string; record: DispatchMeta }[] = [];
  let kept = 0;
  if (!existsSync(root)) return { removed, kept };
  const cutoff = Date.now() - days * 86_400_000;
  for (const id of readdirSync(root)) {
    try {
      const m = readDispatchRecord(id);
      const t = Date.parse(m.finished_at ?? "") || 0;
      if (isRunning(m.status) || !t || t > cutoff) { kept++; continue; }
      expired.push({ id, record: m });
    } catch { kept++; }
  }
  if (!dryRun && expired.length) beforeDelete?.(expired.map((e) => e.record));
  for (const { id } of expired) {
    try {
      if (!dryRun) rmSync(dispatchDir(id), { recursive: true, force: true });
      removed.push(id);
    } catch { kept++; }
  }
  return { removed, kept };
}
