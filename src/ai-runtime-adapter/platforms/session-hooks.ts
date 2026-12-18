import type { RestrictionsReport } from "../restrictions/restrictions.js";

export type SessionHookPoint = "pre_tool" | "post_tool" | "stop";

export interface SessionHookSpec {
  name: string;
  point: SessionHookPoint;
  command: string;
  tools?: string[];
  timeout_seconds?: number;
}

const CLAUDE_POINT: Record<SessionHookPoint, string> = { pre_tool: "PreToolUse", post_tool: "PostToolUse", stop: "Stop" };

export function claudeHooksSettings(specs: SessionHookSpec[] | undefined): Record<string, unknown[]> | undefined {
  if (!specs?.length) return undefined;
  const out: Record<string, unknown[]> = {};
  for (const s of specs) {
    const entry: Record<string, unknown> = { hooks: [{ type: "command", command: s.command, ...(s.timeout_seconds ? { timeout: s.timeout_seconds } : {}) }] };
    if (s.point !== "stop" && s.tools?.length) entry.matcher = s.tools.join("|");
    (out[CLAUDE_POINT[s.point]] ??= []).push(entry);
  }
  return out;
}

export function claudeHooksReport(specs: SessionHookSpec[] | undefined, report: RestrictionsReport): void {
  if (specs?.length) report.applied.push(`session hooks (${specs.map((s) => s.name).join(", ")}): written into the session settings file; a hook can stop a step, and deny rules and server checks still apply`);
}

export function unsupportedHooksReport(specs: SessionHookSpec[] | undefined, report: RestrictionsReport, why: string): void {
  if (specs?.length) report.not_enforced.push(`session hooks (${specs.map((s) => s.name).join(", ")}): ${why}`);
}
