import { workClock, type WorkClock } from "../../ai-runtime-adapter/runtime/work-clock.js";
import type { ProcessSpec, Runtime } from "../../ai-runtime-adapter/runtime/runtime.js";
import { execute, settleExecution, type ExecutionOutcome, type ExecutionReview } from "./execute.js";

const HEARTBEAT_MS = 10_000;
const TAIL_CHARS = 500;

export interface LiveRecord {
  status: string;
  started_at: string;
  finished_at?: string;
  duration_ms?: number;
  exit_code?: number | null;
  output_bytes?: number;
  last_activity_at?: string;
  progress_tail?: string;
  pid?: number;
  pid_started_at?: string;
  runtime_enforcement?: string[];
  error?: string;
}

export interface ExecutionControl { clock: WorkClock; kill(reason: string): void }

export interface ExecutionJob<M extends LiveRecord> {
  meta: M;
  runtime: Runtime;
  timeoutMinutes: number;
  maxCapture: number;
  prepare?(ctl: ExecutionControl): Promise<void>;
  describeError(e: unknown): string;
  process(): ProcessSpec;
  save(meta: M): void;
  started(meta: M): void;
  fill(meta: M, outcome: ExecutionOutcome): void;
  review(meta: M, outcome: ExecutionOutcome): Promise<ExecutionReview>;
  settled(meta: M): Promise<void>;
  finished(meta: M): void;
}

export async function startExecution<M extends LiveRecord>(job: ExecutionJob<M>): Promise<{ pid?: number }> {
  const { meta, runtime } = job;
  const rec: LiveRecord = meta;
  let childPid: number | undefined;
  const clock = workClock(job.timeoutMinutes * 60_000, () => { rec.error = `timed out after ${job.timeoutMinutes} min`; runtime.kill(childPid); });
  if (job.prepare) {
    clock.pause();
    try {
      await job.prepare({ clock, kill: (reason) => { rec.error = reason; runtime.kill(childPid); } });
    } catch (e) {
      clock.stop();
      rec.status = "failed";
      rec.error = job.describeError(e);
      rec.finished_at = new Date().toISOString();
      job.save(meta);
      throw e;
    }
    clock.resume();
  }
  let lastSave = 0;
  const proc = execute(runtime, job.process(), {
    maxCapture: job.maxCapture,
    onData: (snap) => {
      const now = Date.now();
      if (now - lastSave < HEARTBEAT_MS) return;
      lastSave = now;
      rec.last_activity_at = new Date(now).toISOString();
      rec.output_bytes = snap.bytes;
      rec.progress_tail = (snap.stdout + snap.stderr).replace(/\[[0-9;]*[A-Za-z]/g, "").trim().slice(-TAIL_CHARS);
      try { job.save(meta); } catch { return; }
    },
  });
  childPid = proc.pid;
  if (proc.enforcement?.length) rec.runtime_enforcement = proc.enforcement;
  rec.pid = proc.pid;
  job.save(meta);
  job.started(meta);
  if (proc.pid) void runtime.startedAt(proc.pid).then((t) => { if (t && rec.status === "in-flight") { rec.pid_started_at = t; try { job.save(meta); } catch { return; } } });

  void proc.done.then(async (o) => {
    clock.stop();
    rec.output_bytes = o.bytes;
    rec.finished_at = new Date().toISOString();
    rec.duration_ms = Date.parse(rec.finished_at) - Date.parse(rec.started_at);
    rec.exit_code = o.code;
    job.fill(meta, o);
    rec.status = (await settleExecution(o, () => job.review(meta, o), () => rec.error)).status;
    await job.settled(meta);
    job.save(meta);
    job.finished(meta);
  });
  return { pid: proc.pid };
}
