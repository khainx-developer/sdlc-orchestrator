import type { ExecutionEvent } from "./events/bus.js";
import type { ExecutionRecord, ExecutionStatus } from "./execution/record.js";
import type { Permission } from "../ai-runtime-adapter/platforms/platforms.js";
import type { UsageTotals } from "./usage/usage.js";

export interface ExecutionRequest {
  idempotencyKey: string;
  pluginId: string;
  prompt: string;
  workspace: { root: string; readRoots?: string[] };
  permission: Permission;
  requirements?: { platform?: string; model?: string; group?: string };
  limits?: { timeoutMs?: number; maxCostUsd?: number; queueTimeoutMs?: number };
  metadata?: Record<string, unknown>;
}

export interface ExecutionFilter {
  pluginId?: string;
  status?: ExecutionStatus;
  since?: string;
  metadata?: Record<string, unknown>;
  limit?: number;
}

export interface WorkerInfo {
  id: string;
  label: string;
  command: string;
  builtIn: boolean;
  enforcesReadOnly: boolean;
  model?: string;
  health: { status: "ready" | "missing"; detail: string };
}

export interface UsageFilter {
  match?: Record<string, string>;
  sinceMs?: number;
  groupBy?: string[];
}

export interface FactoryClient {
  submit(request: ExecutionRequest): Promise<ExecutionRecord>;
  get(id: string, waitSeconds?: number): Promise<ExecutionRecord>;
  cancel(id: string, reason?: string): Promise<ExecutionRecord>;
  list(filter?: ExecutionFilter): Promise<ExecutionRecord[]>;
  workers(): Promise<WorkerInfo[]>;
  usage(filter?: UsageFilter): Promise<UsageTotals>;
  subscribe(handler: (event: ExecutionEvent) => void): () => void;
}

export interface ExecutionControl {
  clock: { pause(): void; resume(): void };
  kill(reason: string): void;
}

export interface ExecutionSession {
  cwd?: string;
  prompt(executionId: string): string;
  env?(executionId: string): Record<string, string>;
  prepare?(control: ExecutionControl): Promise<void>;
  onFinish?(result: { code: number | null; text: string }): Promise<{ error?: string } | void>;
}

export interface LeasingFactoryClient extends FactoryClient {
  lease(request: ExecutionRequest, session: ExecutionSession): Promise<ExecutionRecord>;
}

export const canLease = (client: FactoryClient): client is LeasingFactoryClient => typeof (client as Partial<LeasingFactoryClient>).lease === "function";

export { executionEvents } from "./events/bus.js";
export type { EventBus, ExecutionEvent } from "./events/bus.js";
export { executionUsage, summarizeUsage, estimateTokens, formatRow, assertWithinCostLimit } from "./usage/usage.js";
export type { UsageEntry, UsageRow } from "./usage/usage.js";
export { runE2eCommand } from "./e2e-run.js";
export { startExecution } from "./execution/service.js";
export { scheduler, Scheduler } from "./execution/scheduler.js";
export type { Slot, Claim } from "./execution/scheduler.js";
export { runCommand } from "./execution/run-command.js";
export { isExecutionRecord } from "./execution/record.js";
export { trustCopilotFolder } from "../ai-runtime-adapter/platforms/copilot-trust.js";
export { runProcess, runShellSync, startBackground } from "../ai-runtime-adapter/runtime/spawn.js";
export { withGitBashOnPath } from "../ai-runtime-adapter/runtime/git-bash.js";
export { resolveExe, findCommand, killTree, checkProcess, processStartTimeAsync } from "../ai-runtime-adapter/runtime/process.js";
export { localRuntime } from "../ai-runtime-adapter/runtime/local.js";
export { selectRuntime } from "../ai-runtime-adapter/runtime/select.js";
export { PLATFORMS, resolvePlatform, mcpClientPlatforms, promptAccessRequest, detectLimit } from "../ai-runtime-adapter/platforms/platforms.js";
export type { SessionHookSpec, SessionHookPoint } from "../ai-runtime-adapter/platforms/platforms.js";
export { DEFAULT_DENY_READ } from "../ai-runtime-adapter/restrictions/restrictions.js";
export { rotatedOrder } from "./groups/rotation.js";
export { groupOrder } from "./groups/resolve.js";

let registered: (() => FactoryClient) | undefined;

export function registerFactoryClient(make: () => FactoryClient): void {
  if (registered) throw new Error("a factory client is already registered");
  registered = make;
}

export function createFactoryClient(): FactoryClient {
  if (!registered) throw new Error("no factory client is registered; a plugin must register one at startup");
  return registered();
}
