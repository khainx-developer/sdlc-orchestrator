export type ExecutionStatus = "queued" | "running" | "completed" | "failed" | "cancelled" | "timed_out";

export interface ExecutionUsage {
  source: "reported" | "estimated";
  input_tokens: number;
  output_tokens: number;
  cost_usd?: number;
}

export interface ExecutionRecord {
  record_version: 1;
  id: string;
  pluginId: string;
  status: ExecutionStatus;
  workspace: { root: string };
  worker: { platform: string; model?: string; source?: string };
  timings: { started_at: string; queued_at?: string; queue_wait_ms?: number; finished_at?: string; last_activity_at?: string; duration_ms?: number };
  process?: { pid?: number; pid_started_at?: string };
  progress?: { output_bytes?: number; progress_tail?: string };
  output?: string;
  exit?: { code?: number | null; error?: string; stderr_tail?: string };
  usage?: ExecutionUsage;
  enforcement?: { applied: string[]; not_enforced: string[] };
  metadata: Record<string, unknown>;
}

export const isExecutionRecord = (raw: unknown): raw is ExecutionRecord =>
  typeof raw === "object" && raw !== null && (raw as { record_version?: unknown }).record_version === 1 && typeof (raw as { id?: unknown }).id === "string";
