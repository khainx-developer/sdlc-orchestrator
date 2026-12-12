import type { Permission, ReadOnlyTools } from "../../../ai-runtime-adapter/platforms/platforms.js";

export type SessionMode = "analysis" | "coding" | "verify";

const VERIFY_TOOLS: ReadOnlyTools = {
  allow: ["Read", "Grep", "Glob", "mcp__playwright", "mcp__dispatch__verify_request_handover", "mcp__dispatch__verify_checkpoint"],
  deny: ["Edit", "Write", "MultiEdit", "NotebookEdit", "Bash", "mcp__workflow-state"],
};

export const permissionFor = (mode: SessionMode): Permission => (mode === "coding" ? "read-write" : "read-only");

export function accessFor(mode: SessionMode): { permission: Permission; label: SessionMode; readOnlyTools?: ReadOnlyTools } {
  return { permission: permissionFor(mode), label: mode, ...(mode === "verify" ? { readOnlyTools: VERIFY_TOOLS } : {}) };
}
