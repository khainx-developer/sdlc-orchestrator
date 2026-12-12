import type { ProcessSpec, Runtime } from "../../ai-runtime-adapter/runtime/runtime.js";

export interface ExecutionOutcome {
  code: number | null;
  spawnError?: Error;
  stdout: string;
  stderr: string;
  combined: string;
  bytes: number;
}

export interface CaptureSnapshot {
  stdout: string;
  stderr: string;
  bytes: number;
}

export interface ExecuteOptions {
  maxCapture: number;
  onData?: (snapshot: CaptureSnapshot) => void;
}

export interface RunningExecution {
  pid?: number;
  enforcement?: string[];
  done: Promise<ExecutionOutcome>;
}

const keepTail = (s: string, max: number) => (s.length > max ? s.slice(-max) : s);

export function execute(runtime: Runtime, spec: ProcessSpec, opts: ExecuteOptions): RunningExecution {
  let stdout = "", stderr = "", combined = "", bytes = 0, settled = false;
  let resolveDone!: (o: ExecutionOutcome) => void;
  const done = new Promise<ExecutionOutcome>((r) => { resolveDone = r; });
  const snapshot = (): CaptureSnapshot => ({ stdout, stderr, bytes });
  const proc = runtime.start(spec, {
    onStdout(d) { stdout = keepTail(stdout + d, opts.maxCapture); combined = keepTail(combined + d, opts.maxCapture); bytes += d.length; opts.onData?.(snapshot()); },
    onStderr(d) { stderr = keepTail(stderr + d, opts.maxCapture); combined = keepTail(combined + d, opts.maxCapture); bytes += d.length; opts.onData?.(snapshot()); },
    onExit(code, error) {
      if (settled) return;
      settled = true;
      resolveDone({ code, spawnError: error, stdout, stderr, combined, bytes });
    },
  });
  return { pid: proc.pid, enforcement: proc.enforcement, done };
}

export interface ExecutionReview { rejected: boolean }

export async function settleExecution(
  outcome: ExecutionOutcome,
  review: (outcome: ExecutionOutcome) => Promise<ExecutionReview>,
  errorOf: () => string | undefined,
): Promise<{ status: "completed" | "failed" }> {
  const verdict = await review(outcome);
  const clean = outcome.code === 0 && !outcome.spawnError && !errorOf() && !verdict.rejected;
  return { status: clean ? "completed" : "failed" };
}
