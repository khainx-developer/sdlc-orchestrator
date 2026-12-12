import { isExecutionRecord } from "../../../ai-factory-core/client.js";
import type { ExecutionRecord, ExecutionStatus } from "../../../ai-factory-core/execution/record.js";
import type { DispatchMeta, DispatchStatus } from "./dispatch-store.js";

export const PLUGIN_ID = "sdlc";

const CORE_KEYS = new Set([
  "dispatch_id", "plugin_id", "status", "project_root", "platform", "model", "model_source", "started_at", "finished_at", "last_activity_at", "duration_ms",
  "queued", "queued_at", "queue_wait_ms", "pid", "pid_started_at", "output_bytes", "progress_tail", "output", "exit_code", "error", "stderr_tail", "usage", "restrictions",
]);

const CORE_STATUS: Record<DispatchStatus, ExecutionStatus> = {
  "in-flight": "running",
  waiting_for_developer: "running",
  paused: "running",
  completed: "completed",
  failed: "failed",
};

const DEFAULT_DISPATCH_STATUS: Partial<Record<ExecutionStatus, DispatchStatus>> = {
  running: "in-flight",
  completed: "completed",
  failed: "failed",
  queued: "in-flight",
  cancelled: "failed",
  timed_out: "failed",
};

const defined = <T extends object>(o: T): T | undefined => (Object.values(o).some((v) => v !== undefined) ? o : undefined);

export function toExecutionRecord(m: DispatchMeta): ExecutionRecord {
  const metadata: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(m)) if (!CORE_KEYS.has(k) && v !== undefined) metadata[k] = v;
  const core = m.queued && m.status === "in-flight" ? "queued" : CORE_STATUS[m.status];
  if (DEFAULT_DISPATCH_STATUS[core] !== m.status) metadata.dispatch_status = m.status;
  const rec: ExecutionRecord = {
    record_version: 1,
    id: m.dispatch_id,
    pluginId: m.plugin_id ?? PLUGIN_ID,
    status: core,
    workspace: { root: m.project_root },
    worker: { platform: m.platform, model: m.model, source: m.model_source },
    timings: { started_at: m.started_at, queued_at: m.queued_at, queue_wait_ms: m.queue_wait_ms, finished_at: m.finished_at, last_activity_at: m.last_activity_at, duration_ms: m.duration_ms },
    process: defined({ pid: m.pid, pid_started_at: m.pid_started_at }),
    progress: defined({ output_bytes: m.output_bytes, progress_tail: m.progress_tail }),
    output: m.output,
    exit: defined({ code: m.exit_code, error: m.error, stderr_tail: m.stderr_tail }),
    usage: m.usage,
    enforcement: m.restrictions,
    metadata,
  };
  return JSON.parse(JSON.stringify(rec));
}

export function fromExecutionRecord(r: ExecutionRecord): DispatchMeta {
  const { dispatch_status, ...rest } = r.metadata as Record<string, unknown> & { dispatch_status?: DispatchStatus };
  const meta = {
    ...rest,
    dispatch_id: r.id,
    plugin_id: r.pluginId === PLUGIN_ID ? undefined : r.pluginId,
    status: dispatch_status ?? DEFAULT_DISPATCH_STATUS[r.status] ?? "failed",
    project_root: r.workspace.root,
    platform: r.worker.platform,
    model: r.worker.model,
    model_source: r.worker.source,
    started_at: r.timings.started_at,
    queued: r.status === "queued" ? true : undefined,
    queued_at: r.timings.queued_at,
    queue_wait_ms: r.timings.queue_wait_ms,
    finished_at: r.timings.finished_at,
    last_activity_at: r.timings.last_activity_at,
    duration_ms: r.timings.duration_ms,
    pid: r.process?.pid,
    pid_started_at: r.process?.pid_started_at,
    output_bytes: r.progress?.output_bytes,
    progress_tail: r.progress?.progress_tail,
    output: r.output,
    exit_code: r.exit?.code,
    error: r.exit?.error,
    stderr_tail: r.exit?.stderr_tail,
    usage: r.usage,
    restrictions: r.enforcement,
  };
  return JSON.parse(JSON.stringify(meta));
}

export function parseDispatchFile(raw: unknown): DispatchMeta {
  return isExecutionRecord(raw) ? fromExecutionRecord(raw) : (raw as DispatchMeta);
}
