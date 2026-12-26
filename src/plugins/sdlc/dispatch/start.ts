import { randomUUID } from "node:crypto";
import { requireAssessmentRecord } from "../stores/assessment-store.js";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { dispatchDir, writeDispatchRecord, type DispatchMeta, type RotationAttempt } from "../stores/dispatch-store.js";
import { ownerStamp } from "./owner.js";
import { PLUGIN_ID } from "../stores/dispatch-record.js";
import { loadConfig, repoSettings, requireModel } from "../../../config/config.js";
import { budgetStatus } from "../stores/budget.js";
import { redactForRepo, redactSecrets } from "../../../config/redact.js";
import { sessionHooksFor } from "../stores/hooks.js";
import { mcpSpecs } from "../../../config/project-mcp.js";
import { restrictionsFor } from "../../../config/restrictions.js";
import { dispatchUsage, usageEntries } from "../stores/usage.js";
import { snapshotBefore, reviewSession } from "./pipeline.js";
import type { Slot } from "../../../ai-factory-core/client.js";
import { promptAccessRequest, resolvePlatform, detectLimit, localRuntime, selectRuntime, resolveExe, withGitBashOnPath, assertWithinCostLimit, executionEvents, startExecution, scheduler, trustCopilotFolder, type ExecutionEvent } from "../../../ai-factory-core/client.js";
import { accessFor } from "./session-mode.js";

import { running, waiting } from "./live-dispatches.js";
import type { StartArgs } from "./start-args.js";

const MAX_CAPTURE = 16 * 1024 * 1024;
const VERIFY_TEXT_FIELDS = ["output", "artifact", "progress_tail", "stderr_tail", "error"] as const;
const save = writeDispatchRecord;

function costScope(a: StartArgs): Record<string, string> | undefined {
  if (a.task_id) return { task_id: a.task_id };
  return a.pluginId ? { plugin_id: a.pluginId } : undefined;
}

async function rotateOnLimit(a: StartArgs, meta: DispatchMeta, code: number | null): Promise<void> {
  if (a.session || meta.status !== "failed" || code === 0 || meta.error?.startsWith("timed out")) return;
  const { override } = resolvePlatform(a.platformId, loadConfig().platforms);
  if (!detectLimit(meta.output ?? "", meta.stderr_tail ?? "", override)) return;
  meta.rate_limited = true;
  const next = a.alternates?.[0];
  if (!next) return;
  const touched = meta.files_touched ?? [];
  if (a.kind !== "analysis" && touched.length) {
    meta.rotation_skipped = `the session hit a limit after changing ${touched.length} file(s); not rotating automatically, so the next member does not build on partial work (${touched.slice(0, 5).join(", ")})`;
    return;
  }
  try {
    const attempt: RotationAttempt = { dispatch_id: meta.dispatch_id, platform: meta.platform, model: meta.model, reason: "usage or rate limit" };
    const started = await startAgentDispatch({ ...next(), alternates: a.alternates!.slice(1), rotatedFrom: [...(a.rotatedFrom ?? []), attempt] });
    meta.superseded_by = started.dispatch_id;
  } catch (e: any) {
    meta.rotation_error = `could not start the next group member: ${e.message}`;
  }
}

function dispatchEvent(name: ExecutionEvent["name"], a: StartArgs, meta: DispatchMeta | undefined, more: Partial<ExecutionEvent>): ExecutionEvent {
  return {
    name, executionId: meta?.dispatch_id, worker: { platform: meta?.platform ?? a.platformId, model: meta?.model ?? a.req.model },
    metadata: { ...a.requestMetadata, plugin_id: a.pluginId ?? PLUGIN_ID, project_root: a.req.projectRoot, ...(a.task_id ? { task_id: a.task_id } : {}), kind: a.kind }, ...more,
  };
}

export async function startAgentDispatch(a: StartArgs): Promise<DispatchMeta> {
  const cfg = loadConfig();
  if (!a.assessmentSession) requireAssessmentRecord(a.task_id);
  if (!a.overrideBudget) {
    const b = a.task_id ? budgetStatus(a.task_id, a.req.projectRoot) : null;
    if (b?.exceeded && b.action === "block") throw new Error(`${b.message} Ask the human whether to continue; to go ahead pass override_budget=true, or raise the budget in config.json.`);
  }
  if (!a.overrideBudget) assertWithinCostLimit({ maxCostUsd: a.req.maxCostUsd, scope: costScope(a) }, usageEntries());
  const { override: platformOverride } = resolvePlatform(a.platformId, cfg.platforms);
  if (requireModel(a.req.projectRoot) && !(a.req.model ?? platformOverride.model)) {
    throw new Error(`no model is set for this ${a.kind} session on ${a.platformId}, and require_model is on, so the CLI default is not allowed. Define the model groups small, medium and large (sdlc-orchestrator groups add small <platform>:<model>), set a repo model (config set model <name> --repo <path>), or name a model on the call. To allow the CLI default, turn require_model off.`);
  }
  executionEvents.publish(dispatchEvent("execution.queued", a, undefined, {}));
  const id = `d_${randomUUID().slice(0, 8)}`;
  const workerId = resolvePlatform(a.platformId, cfg.platforms).platform.id;
  const claim = scheduler.request(workerId, platformOverride.max_concurrent ?? cfg.max_concurrent, a.queueTimeoutMs);
  return claim.slot ? launchDispatch(a, id, claim.slot) : enqueueDispatch(a, id, workerId, claim);
}

function enqueueDispatch(a: StartArgs, id: string, workerId: string, claim: { ready: Promise<Slot>; cancel(reason: string): void }): DispatchMeta {
  const queuedAt = new Date().toISOString();
  const meta: DispatchMeta = {
    dispatch_id: id, kind: a.kind, task_id: a.task_id ?? "", platform: workerId, project_root: a.req.projectRoot, model: a.req.model,
    status: "in-flight", started_at: queuedAt, queued: true, queued_at: queuedAt, ...ownerStamp(),
    ...(a.idempotencyKey ? { idempotency_key: a.idempotencyKey } : {}), ...(a.pluginId ? { plugin_id: a.pluginId } : {}), ...(a.requestMetadata ? { request_metadata: a.requestMetadata } : {}),
  };
  mkdirSync(dispatchDir(id), { recursive: true });
  save(meta);
  let cancelled = false;
  waiting.set(id, (reason) => { cancelled = true; claim.cancel(reason); });
  const fail = (message: string) => {
    meta.status = "failed"; meta.error = message; meta.finished_at = new Date().toISOString();
    save(meta);
  };
  void claim.ready.then(
    async (slot) => {
      try {
        if (cancelled) { slot.release(); return; }
        await launchDispatch(a, id, slot, () => cancelled, queuedAt);
      } catch (e: any) {
        fail(redactSecrets(String(e?.message ?? e)).text);
        executionEvents.publish(dispatchEvent("execution.failed", a, meta, { status: "failed" }));
      } finally { waiting.delete(id); }
    },
    (e: Error) => {
      waiting.delete(id);
      if (cancelled) return;
      fail(e.message);
      executionEvents.publish(dispatchEvent("execution.failed", a, meta, { status: "failed" }));
    },
  );
  return meta;
}

async function launchDispatch(a: StartArgs, id: string, slot: Slot, cancelled: () => boolean = () => false, queuedAt?: string): Promise<DispatchMeta> {
  try {
    return await startLaunched(a, id, slot, cancelled, queuedAt);
  } catch (e) {
    slot.release();
    throw e;
  }
}

async function startLaunched(a: StartArgs, id: string, slot: Slot, cancelled: () => boolean, queuedAt?: string): Promise<DispatchMeta> {
  const cfg = loadConfig();
  if (a.session) a = { ...a, req: { ...a.req, prompt: a.session.prompt(id) } };
  const redaction = redactForRepo(a.req.projectRoot, a.req.prompt);
  if (redaction) a = { ...a, req: { ...a.req, prompt: redaction.text } };
  const { platform, override } = resolvePlatform(a.platformId, cfg.platforms);
  if (platform.id === "copilot") { trustCopilotFolder(a.req.projectRoot); if (a.workDir) trustCopilotFolder(a.workDir); }
  mkdirSync(dispatchDir(id), { recursive: true });
  const promptFile = join(dispatchDir(id), "prompt.md");
  writeFileSync(promptFile, a.req.prompt);

  const runtime = a.runtime ?? (a.kind === "verify" ? localRuntime : selectRuntime(override.runtime, cfg.container));
  const exe = runtime.isolated ? (override.command ?? platform.command) : resolveExe(override.command ?? platform.command);
  const isShim = !runtime.isolated && process.platform === "win32" && /\.(cmd|bat)$/i.test(exe);
  let via = override.prompt_via ?? platform.promptVia;
  if (via === "arg" && isShim) via = "file";
  if (via === "arg" && a.req.prompt.length > 8000) via = "file";
  const promptArg = via === "file" ? `Read the file ${promptFile} and follow the instructions in it exactly.` : a.req.prompt;

  const cfgRoot = a.req.projectRoot;
  const root = a.workDir ?? cfgRoot;
  const verifying = a.kind === "verify";
  const generic = a.kind === "generic";
  const writes = a.kind !== "analysis" && !verifying && !generic;
  const grantsWrite = generic ? a.permission === "read-write" : writes;
  const extraReadRoots = verifying && !a.req.extraReadRoots.includes(root) ? [...a.req.extraReadRoots, root] : a.req.extraReadRoots;
  const mcp = verifying ? a.session?.mcp?.() : undefined;
  const projectMcp = a.mcpSession ? mcpSpecs(cfgRoot, a.mcpSession) : {};
  const req = promptAccessRequest({ ...a.req, ...(mcp ? { mcp } : {}), ...(platform.passesProjectMcp ? { projectMcp } : {}), extraReadRoots, projectRoot: a.workDir ?? a.req.projectRoot, ...accessFor(verifying ? "verify" : grantsWrite ? "coding" : "analysis"), promptFile, restrictions: restrictionsFor(cfgRoot), sessionHooks: sessionHooksFor(cfgRoot) }, platform, via);
  const inv = platform.build(req, override, promptArg);
  if (!platform.passesProjectMcp && Object.keys(projectMcp).length) inv.restrictions?.not_enforced.push(`project MCP servers not passed to ${platform.label}: ${Object.keys(projectMcp).join(", ")}`);
  const secretFiles = (inv.files ?? []).filter((f) => f.secret).map((f) => f.path);
  const dropSecretFiles = () => { for (const f of secretFiles) rmSync(f, { force: true }); };
  const repos = a.repos ?? [root];
  const settings = repoSettings(cfgRoot);
  const pre = await snapshotBefore({ kind: a.kind, root, repos, writes, frozenFiles: a.frozenFiles, frozenDir: join(dispatchDir(id), "frozen") });

  const meta: DispatchMeta = {
    dispatch_id: id, kind: a.kind, task_id: a.task_id ?? "", platform: platform.id, project_root: cfgRoot,
    status: "in-flight", started_at: new Date().toISOString(), ...ownerStamp(), skill_version: a.skill_version, branch: a.branch,
    worktree: a.workDir, prompt_chars: a.req.prompt.length, repo_instructions: a.repoInstructions, model: a.req.model ?? override.model, model_source: a.req.model ? (a.modelSource ?? "set") : override.model ? `platforms.${platform.id}.model` : "CLI default",
  };
  if (queuedAt) { meta.queued_at = queuedAt; meta.queue_wait_ms = Date.parse(meta.started_at) - Date.parse(queuedAt); }
  if (a.rotatedFrom?.length) meta.rotated_from = a.rotatedFrom;
  if (a.idempotencyKey) meta.idempotency_key = a.idempotencyKey;
  if (a.pluginId) meta.plugin_id = a.pluginId;
  if (a.requestMetadata) meta.request_metadata = a.requestMetadata;
  if (redaction && Object.keys(redaction.counts).length) meta.redacted = redaction.counts;
  if (inv.restrictions && (inv.restrictions.applied.length || inv.restrictions.not_enforced.length)) meta.restrictions = inv.restrictions;
  if (pre.frozenSnapshot) { meta.frozen_files = a.frozenFiles; meta.frozen_backup = join(dispatchDir(id), "frozen"); }
  const persist = () => {
    if (verifying) for (const f of VERIFY_TEXT_FIELDS) if (meta[f]) meta[f] = redactSecrets(meta[f]!).text;
    Object.assign(meta, ownerStamp());
    save(meta);
  };
  const timeoutMinutes = a.timeoutMs ? a.timeoutMs / 60_000 : cfg.dispatch_timeout_minutes;
  if (cancelled()) { slot.release(); return meta; }
  for (const f of inv.files ?? []) writeFileSync(f.path, f.content, f.secret ? { mode: 0o600 } : undefined);
  await startExecution({
    meta, runtime, timeoutMinutes, maxCapture: MAX_CAPTURE,
    prepare: a.session ? (ctl) => a.session!.prepare(meta, ctl) : undefined,
    describeError: (e: any) => redactSecrets(String(e?.message ?? e)).text,
    process: () => {
      const cwd = a.session?.cwd ?? root;
      if (a.session) mkdirSync(cwd, { recursive: true });
      const workspace = { root, readRoots: [...new Set([...req.extraReadRoots, dirname(promptFile)])], writable: grantsWrite };
      const base = a.session ? { ...process.env, ...a.session.env(meta) } : process.env;
      const env = runtime.isolated ? base : withGitBashOnPath(base);
      return { command: exe, args: inv.args, cwd, shell: isShim, stdin: inv.stdin, workspace, ...(env !== process.env ? { env } : {}) };
    },
    save: persist,
    started: () => {
      executionEvents.publish(dispatchEvent("execution.started", a, meta, {}));
      running.set(id, { meta, pid: meta.pid, runtime });
    },
    fill: (m, o) => {
      const text = platform.parseOutput(o.stdout).trim();
      m.output = text;
      const leaked = verifying ? redactSecrets(text) : redactForRepo(cfgRoot, text);
      if (leaked && Object.keys(leaked.counts).length) m.secrets_in_output = leaked.counts;
      m.usage = dispatchUsage(platform.parseUsage?.(o.stdout) ?? null, a.req.prompt.length, text.length);
      const over = a.task_id ? budgetStatus(a.task_id, cfgRoot, m.usage) : null;
      if (over?.exceeded) m.budget_warning = over.message;
      m.stderr_tail = o.stderr.slice(-2000);
      if (o.spawnError) m.error = `could not start '${exe}': ${o.spawnError.message}`;
    },
    review: (m, o) => reviewSession({ a, meta: m, code: o.code, text: m.output ?? "", root, cfgRoot, repos, settings, pre, writes, timeoutMinutes }),
    settled: (m) => rotateOnLimit(a, m, m.exit_code ?? null),
    finished: (m) => {
      executionEvents.publish(dispatchEvent(m.status === "completed" ? "execution.completed" : "execution.failed", a, m, { status: m.status, exitCode: m.exit_code }));
      running.delete(id);
      slot.release();
      dropSecretFiles();
    },
  }).catch((e) => { dropSecretFiles(); throw e; });
  return meta;
}

