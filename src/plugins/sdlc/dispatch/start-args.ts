import { type DispatchMeta, type RotationAttempt } from "../stores/dispatch-store.js";
import type { WorkClock } from "../../../ai-runtime-adapter/runtime/work-clock.js";
import type { Runtime } from "../../../ai-runtime-adapter/runtime/runtime.js";
import type { McpSession } from "../../../config/project-mcp.js";
import type { McpAccess, DispatchRequest, Permission } from "../../../ai-runtime-adapter/platforms/platforms.js";

export interface SessionControl { clock: WorkClock; kill(reason: string): void }

export interface SessionHooks {
  cwd: string;
  prompt(dispatchId: string): string;
  env(meta: DispatchMeta): Record<string, string>;
  mcp?(): McpAccess;
  prepare(meta: DispatchMeta, ctl: SessionControl): Promise<void>;
  onFinish(meta: DispatchMeta, r: { code: number | null; text: string }): Promise<void>;
}

export interface StartArgs {
  kind: "analysis" | "coding" | "test-authoring" | "e2e" | "verify" | "generic";
  session?: SessionHooks;
  mcpSession?: McpSession;
  task_id?: string;
  permission?: Permission;
  platformId: string;
  req: Omit<DispatchRequest, "promptFile" | "permission" | "label" | "readOnlyTools">;
  skill_version?: string;
  branch?: string;
  repos?: string[];
  targetFiles?: string[];
  scopeCheck?: "fail";
  frozenFiles?: string[];
  testPaths?: string[];
  e2ePaths?: string[];
  e2eCommand?: string;
  workDir?: string;
  overrideBudget?: boolean;
  repoInstructions?: DispatchMeta["repo_instructions"];
  modelSource?: string;
  alternates?: (() => StartArgs)[];
  rotatedFrom?: RotationAttempt[];
  runtime?: Runtime;
  timeoutMs?: number;
  queueTimeoutMs?: number;
  idempotencyKey?: string;
  pluginId?: string;
  requestMetadata?: Record<string, unknown>;
  assessmentSession?: boolean;
}

