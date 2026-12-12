import type { ExecutionUsage } from "../execution/record.js";

export const estimateTokens = (chars: number) => Math.ceil(Math.max(0, chars) / 4);

export function executionUsage(reported: Omit<ExecutionUsage, "source"> | null, promptChars: number, outputChars: number): ExecutionUsage {
  if (reported) return { source: "reported", ...reported };
  return { source: "estimated", input_tokens: estimateTokens(promptChars), output_tokens: estimateTokens(outputChars) };
}

export interface UsageRow {
  dispatches: number;
  input_tokens: number;
  output_tokens: number;
  cost_usd: number;
  reported: number;
  duration_ms: number;
}

export interface UsageEntry {
  at: number;
  duration_ms?: number;
  usage?: ExecutionUsage;
  tags: Record<string, string>;
}

export const emptyUsageRow = (): UsageRow => ({ dispatches: 0, input_tokens: 0, output_tokens: 0, cost_usd: 0, reported: 0, duration_ms: 0 });

function add(row: UsageRow, e: UsageEntry) {
  const u = e.usage;
  row.dispatches++;
  row.duration_ms += e.duration_ms ?? 0;
  if (!u) return;
  row.input_tokens += u.input_tokens;
  row.output_tokens += u.output_tokens;
  row.cost_usd += u.cost_usd ?? 0;
  if (u.source === "reported") row.reported++;
}

export interface UsageQuery {
  match?: Record<string, string>;
  sinceMs?: number;
  groupBy?: string[];
}

export interface UsageTotals {
  total: UsageRow;
  groups: Record<string, Record<string, UsageRow>>;
}

export function summarizeUsage(entries: Iterable<UsageEntry>, q: UsageQuery = {}): UsageTotals {
  const out: UsageTotals = { total: emptyUsageRow(), groups: Object.fromEntries((q.groupBy ?? []).map((g) => [g, {}])) };
  for (const e of entries) {
    if (q.sinceMs && e.at < q.sinceMs) continue;
    if (Object.entries(q.match ?? {}).some(([k, v]) => e.tags[k] !== v)) continue;
    for (const g of q.groupBy ?? []) add((out.groups[g][e.tags[g]] ??= emptyUsageRow()), e);
    add(out.total, e);
  }
  return out;
}

export class CostLimitError extends Error {
  constructor(readonly maxCostUsd: number, readonly usedCostUsd: number) {
    super(`cost limit reached: $${usedCostUsd.toFixed(2)} used of $${maxCostUsd.toFixed(2)} allowed for this request's scope; the request was not started`);
  }
}

export function assertWithinCostLimit(limit: { maxCostUsd?: number; scope?: Record<string, string> }, entries: Iterable<UsageEntry>): void {
  if (!limit.maxCostUsd || limit.maxCostUsd <= 0) return;
  const used = summarizeUsage(entries, { match: limit.scope }).total.cost_usd;
  if (used >= limit.maxCostUsd) throw new CostLimitError(limit.maxCostUsd, used);
}

export function formatRow(r: UsageRow): string {
  const cost = r.cost_usd ? `, $${r.cost_usd.toFixed(2)}` : "";
  const exact = r.reported === r.dispatches ? "reported" : r.reported ? `${r.reported} of ${r.dispatches} reported, rest estimated` : "estimated, lower bound";
  return `${r.dispatches} dispatch(es), ${r.input_tokens} in / ${r.output_tokens} out tokens (${exact})${cost}, ${Math.round(r.duration_ms / 1000)}s`;
}
