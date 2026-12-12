import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { dataDir } from "../../../shared/paths.js";
import { readDispatchRecord, isRunning, type DispatchMeta, type DispatchUsage } from "./dispatch-store.js";
import { PLUGIN_ID } from "./dispatch-record.js";
import { executionUsage, summarizeUsage, estimateTokens, formatRow, type UsageEntry, type UsageRow } from "../../../ai-factory-core/usage/usage.js";

export { estimateTokens, formatRow, type UsageRow };

export const dispatchUsage = (reported: Omit<DispatchUsage, "source"> | null, promptChars: number, outputChars: number): DispatchUsage =>
  executionUsage(reported, promptChars, outputChars);

export interface UsageSummary {
  total: UsageRow;
  by_kind: Record<string, UsageRow>;
  by_platform: Record<string, UsageRow>;
  by_task: Record<string, UsageRow>;
  note: string;
}

export function usageEntries(): UsageEntry[] {
  const root = join(dataDir(), "dispatches");
  if (!existsSync(root)) return [];
  const out: UsageEntry[] = [];
  for (const id of readdirSync(root)) {
    let m: DispatchMeta;
    try { m = readDispatchRecord(id); } catch { continue; }
    if (m.kind === "test" || isRunning(m.status)) continue;
    out.push({ at: Date.parse(m.finished_at ?? m.started_at) || 0, duration_ms: m.duration_ms, usage: m.usage, tags: { kind: m.kind, platform: m.platform, ...(m.task_id ? { task_id: m.task_id } : {}), plugin_id: m.plugin_id ?? PLUGIN_ID } });
  }
  return out;
}

export function usageSummary(opts: { taskId?: string; days?: number } = {}): UsageSummary {
  const t = summarizeUsage(usageEntries(), {
    match: opts.taskId ? { task_id: opts.taskId } : undefined,
    sinceMs: opts.days ? Date.now() - opts.days * 86_400_000 : undefined,
    groupBy: ["kind", "platform", "task_id"],
  });
  return {
    total: t.total, by_kind: t.groups.kind, by_platform: t.groups.platform, by_task: t.groups.task_id,
    note: "Tokens marked reported come from the AI CLI. Estimated ones count only the prompt sent and the text printed (a lower bound: files the session read are not included). Cost is only available where the CLI reports it (Claude Code).",
  };
}
