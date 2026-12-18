import { executionEvents, groupOrder, summarizeUsage, findCommand, PLATFORMS, type FactoryClient, type LeasingFactoryClient, type ExecutionSession, type ExecutionFilter, type ExecutionRequest, type UsageFilter, type WorkerInfo } from "../../../ai-factory-core/client.js";
import type { ExecutionRecord } from "../../../ai-factory-core/execution/record.js";
import { redactSecrets } from "../../../config/redact.js";
import { loadConfig } from "../../../config/config.js";
import { allDispatches, isRunning, type DispatchMeta } from "../stores/dispatch-store.js";
import { toExecutionRecord, PLUGIN_ID } from "../stores/dispatch-record.js";
import { usageEntries } from "../stores/usage.js";
import { startAgentDispatch, getDispatch, cancelDispatch, type StartArgs, type SessionHooks } from "./runner.js";

const POLL_MS = 2000;
const MAX_WAIT_S = 55;

const REQUEST_KINDS = ["analysis", "coding", "test-authoring", "e2e"] as const;

function kindOf(value: unknown): StartArgs["kind"] {
  if (value === undefined) return "generic";
  if (!(REQUEST_KINDS as readonly unknown[]).includes(value)) throw new Error(`unknown kind '${String(value)}' in the request metadata; use one of ${REQUEST_KINDS.join(", ")} or leave it out`);
  return value as StartArgs["kind"];
}

function startArgsOf(r: ExecutionRequest, member?: { platform: string; model?: string }, alternate = false): StartArgs {
  const meta = r.metadata ?? {};
  return {
    kind: kindOf(meta.kind),
    task_id: typeof meta.task_id === "string" && meta.task_id ? meta.task_id : undefined,
    permission: r.permission,
    platformId: member?.platform ?? r.requirements?.platform ?? loadConfig().default_platform,
    req: { projectRoot: r.workspace.root, extraReadRoots: r.workspace.readRoots ?? [], prompt: r.prompt, model: member ? member.model : r.requirements?.model, maxCostUsd: r.limits?.maxCostUsd },
    timeoutMs: r.limits?.timeoutMs,
    queueTimeoutMs: r.limits?.queueTimeoutMs,
    ...(alternate ? {} : { idempotencyKey: r.idempotencyKey }),
    pluginId: r.pluginId,
    requestMetadata: r.metadata,
  };
}

const healthOf = (command: string): WorkerInfo["health"] => {
  const found = findCommand(command);
  return found ? { status: "ready", detail: `found ${found}` } : { status: "missing", detail: `command '${command}' was not found` };
};

const matches = (m: DispatchMeta, f: ExecutionFilter): boolean => {
  const rec = toExecutionRecord(m);
  if (f.pluginId && rec.pluginId !== f.pluginId) return false;
  if (f.status && rec.status !== f.status) return false;
  if (f.since && m.started_at < f.since) return false;
  return Object.entries(f.metadata ?? {}).every(([k, v]) => rec.metadata[k] === v);
};

function hooksOf(session: ExecutionSession, root: string): SessionHooks {
  return {
    cwd: session.cwd ?? root,
    prompt: (id) => session.prompt(id),
    env: (meta) => session.env?.(meta.dispatch_id) ?? {},
    prepare: async (_meta, ctl) => { await session.prepare?.(ctl); },
    onFinish: async (meta, r) => {
      const out = await session.onFinish?.(r);
      if (out && out.error) meta.error ??= redactSecrets(out.error).text;
    },
  };
}

export class DispatchFactoryClient implements LeasingFactoryClient {
  async lease(request: ExecutionRequest, session: ExecutionSession): Promise<ExecutionRecord> {
    const prior = allDispatches().find((m) => m.idempotency_key === request.idempotencyKey);
    if (prior) return toExecutionRecord(getDispatch(prior.dispatch_id));
    if (request.requirements?.group) throw new Error("a lease names a platform and model, not a group");
    return toExecutionRecord(await startAgentDispatch({ ...startArgsOf(request), session: hooksOf(session, request.workspace.root) }));
  }

  async submit(request: ExecutionRequest): Promise<ExecutionRecord> {
    const prior = allDispatches().find((m) => m.idempotency_key === request.idempotencyKey);
    if (prior) return toExecutionRecord(getDispatch(prior.dispatch_id));
    const want = request.requirements;
    if (want?.group && (want.platform || want.model)) throw new Error("a request names a group or a platform or model, not both");
    const plan = want?.group ? groupOrder(want.group) : [undefined];
    return toExecutionRecord(await startAgentDispatch({ ...startArgsOf(request, plan[0]), alternates: plan.slice(1).map((m) => () => startArgsOf(request, m, true)) }));
  }

  async submitSession(args: StartArgs): Promise<DispatchMeta> {
    return startAgentDispatch(args);
  }

  async get(id: string, waitSeconds = 0): Promise<ExecutionRecord> {
    const until = Date.now() + Math.min(MAX_WAIT_S, Math.max(0, waitSeconds)) * 1000;
    while (isRunning(getDispatch(id).status) && Date.now() < until) await new Promise((r) => setTimeout(r, POLL_MS));
    return toExecutionRecord(getDispatch(id));
  }

  async cancel(id: string, reason?: string): Promise<ExecutionRecord> {
    return toExecutionRecord(cancelDispatch(id, reason));
  }

  async list(filter: ExecutionFilter = {}): Promise<ExecutionRecord[]> {
    const rows = allDispatches().filter((m) => matches(m, filter)).sort((a, b) => b.started_at.localeCompare(a.started_at));
    return rows.slice(0, filter.limit ?? rows.length).map(toExecutionRecord);
  }

  async workers(): Promise<WorkerInfo[]> {
    const cfg = loadConfig();
    const builtIn = Object.values(PLATFORMS).filter((p) => p.id !== "generic").map((p): WorkerInfo => ({
      id: p.id, label: p.label, command: cfg.platforms[p.id]?.command ?? p.command, builtIn: true, enforcesReadOnly: p.enforcesReadOnly, model: cfg.platforms[p.id]?.model,
      health: healthOf(cfg.platforms[p.id]?.command ?? p.command),
    }));
    const custom = Object.entries(cfg.platforms).filter(([id]) => !PLATFORMS[id]).map(([id, o]): WorkerInfo => ({
      id, label: id, command: o.command ?? "", builtIn: false, enforcesReadOnly: false, model: o.model, health: healthOf(o.command ?? ""),
    }));
    return [...builtIn, ...custom];
  }

  async usage(filter: UsageFilter = {}) {
    return summarizeUsage(usageEntries(), filter);
  }

  subscribe(handler: Parameters<FactoryClient["subscribe"]>[0]): () => void {
    return executionEvents.subscribe("*", handler);
  }
}

export const factoryClient = new DispatchFactoryClient();
export { PLUGIN_ID };
