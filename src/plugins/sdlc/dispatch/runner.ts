import { randomUUID } from "node:crypto";
import { requireAssessmentRecord } from "../stores/assessment-store.js";
import { mkdirSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { dispatchDir, writeDispatchRecord, readDispatchMeta, isRunning, type DispatchMeta, type RotationAttempt } from "../stores/dispatch-store.js";
import { PLUGIN_ID } from "../stores/dispatch-record.js";
import { readVerifyState, updateVerifyState, effectiveStatus, expiredDeadline, openHandover } from "../stores/verify-state.js";
import type { WorkClock } from "../../../ai-runtime-adapter/runtime/work-clock.js";
import { loadConfig, projectConfig, repoSettings, requireModel } from "../../../config/config.js";
import { budgetStatus } from "../stores/budget.js";
import { redactForRepo, redactSecrets } from "../../../config/redact.js";
import { restrictionsFor } from "../../../config/restrictions.js";
import { dispatchUsage, usageEntries } from "../stores/usage.js";
import type { Runtime } from "../../../ai-runtime-adapter/runtime/runtime.js";
import { snapshotBefore, reviewSession } from "./pipeline.js";
import type { Slot } from "../../../ai-factory-core/client.js";
import { promptAccessRequest, resolvePlatform, detectLimit, localRuntime, selectRuntime, resolveExe, withGitBashOnPath, killTree, checkProcess, assertWithinCostLimit, executionEvents, startExecution, scheduler, runCommand, trustCopilotFolder, type ExecutionEvent } from "../../../ai-factory-core/client.js";
import { installHookSubscriber } from "./hook-subscriber.js";
import type { McpAccess, DispatchRequest, Permission } from "../../../ai-runtime-adapter/platforms/platforms.js";
import { accessFor } from "./session-mode.js";
import { classifyTestRun } from "./guards.js";

export type { DispatchMeta };

const MAX_CAPTURE = 16 * 1024 * 1024;

const save = writeDispatchRecord;

export { git, changedFiles, resolveBase, ensureBranch } from "./git.js";

export interface SessionControl { clock: WorkClock; kill(reason: string): void }

export interface SessionHooks {
  cwd: string;
  prompt(dispatchId: string): string;
  env(meta: DispatchMeta): Record<string, string>;
  mcp?(): McpAccess;
  prepare(meta: DispatchMeta, ctl: SessionControl): Promise<void>;
  onFinish(meta: DispatchMeta, r: { code: number | null; text: string }): Promise<void>;
}

const VERIFY_TEXT_FIELDS = ["output", "artifact", "progress_tail", "stderr_tail", "error"] as const;

export interface StartArgs {
  kind: "analysis" | "coding" | "test-authoring" | "e2e" | "verify" | "generic";
  session?: SessionHooks;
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

installHookSubscriber();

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

const waiting = new Map<string, (reason: string) => void>();

function enqueueDispatch(a: StartArgs, id: string, workerId: string, claim: { ready: Promise<Slot>; cancel(reason: string): void }): DispatchMeta {
  const queuedAt = new Date().toISOString();
  const meta: DispatchMeta = {
    dispatch_id: id, kind: a.kind, task_id: a.task_id ?? "", platform: workerId, project_root: a.req.projectRoot, model: a.req.model,
    status: "in-flight", started_at: queuedAt, queued: true, queued_at: queuedAt,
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
  if (via === "arg" && isShim) via = "file"; // shims go through cmd.exe, where multi-line args cannot be quoted safely
  if (via === "arg" && a.req.prompt.length > 8000) via = "file";
  const promptArg = via === "file" ? `Read the file ${promptFile} and follow the instructions in it exactly.` : a.req.prompt;

  const cfgRoot = a.req.projectRoot; // identifies the repo in config.json, budgets and dispatch records
  const root = a.workDir ?? cfgRoot;  // where the session runs and where its changes are judged
  const verifying = a.kind === "verify";
  const generic = a.kind === "generic";
  const writes = a.kind !== "analysis" && !verifying && !generic;
  const grantsWrite = generic ? a.permission === "read-write" : writes;
  const extraReadRoots = verifying && !a.req.extraReadRoots.includes(root) ? [...a.req.extraReadRoots, root] : a.req.extraReadRoots;
  const mcp = verifying ? a.session?.mcp?.() : undefined;
  const req = promptAccessRequest({ ...a.req, ...(mcp ? { mcp } : {}), extraReadRoots, projectRoot: a.workDir ?? a.req.projectRoot, ...accessFor(verifying ? "verify" : grantsWrite ? "coding" : "analysis"), promptFile, restrictions: restrictionsFor(cfgRoot) }, platform, via);
  const inv = platform.build(req, override, promptArg);
  for (const f of inv.files ?? []) writeFileSync(f.path, f.content);
  const repos = a.repos ?? [root];
  const settings = repoSettings(cfgRoot);
  const pre = await snapshotBefore({ kind: a.kind, root, repos, writes, frozenFiles: a.frozenFiles, frozenDir: join(dispatchDir(id), "frozen") });

  const meta: DispatchMeta = {
    dispatch_id: id, kind: a.kind, task_id: a.task_id ?? "", platform: platform.id, project_root: cfgRoot,
    status: "in-flight", started_at: new Date().toISOString(), skill_version: a.skill_version, branch: a.branch,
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
    save(meta);
  };
  const timeoutMinutes = a.timeoutMs ? a.timeoutMs / 60_000 : cfg.dispatch_timeout_minutes;
  if (cancelled()) { slot.release(); return meta; }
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
    },
  });
  return meta;
}

export function detectTestCommand(root: string): string | null {
  const cfg = projectConfig(root)?.test_command;
  if (cfg) return cfg;
  if (existsSync(join(root, "package.json"))) return "npm test";
  if (existsSync(join(root, "pom.xml"))) return "mvn -q test";
  if (existsSync(join(root, "gradlew")) || existsSync(join(root, "build.gradle"))) return "gradle test";
  if (existsSync(join(root, "pyproject.toml")) || existsSync(join(root, "pytest.ini"))) return "pytest -q";
  if (existsSync(join(root, "go.mod"))) return "go test ./...";
  if (readdirHas(root, /\.sln$/)) return "dotnet test";
  return null;
}
function readdirHas(dir: string, re: RegExp) {
  try { return readdirSync(dir).some((f: string) => re.test(f)); } catch { return false; }
}

export function startTestDispatch(task_id: string, root: string, command: string, expectFail = false, workDir?: string): DispatchMeta {
  const id = `d_${randomUUID().slice(0, 8)}`;
  mkdirSync(dispatchDir(id), { recursive: true });
  const meta: DispatchMeta = { dispatch_id: id, kind: "test", task_id, platform: "shell", project_root: root, status: "in-flight", started_at: new Date().toISOString(), worktree: workDir };
  const run = runCommand(localRuntime, { command, cwd: workDir ?? root });
  meta.pid = run.pid;
  save(meta);
  running.set(id, { meta, pid: run.pid, runtime: localRuntime });
  void run.done.then((r) => {
    meta.finished_at = new Date().toISOString();
    meta.duration_ms = Date.parse(meta.finished_at) - Date.parse(meta.started_at);
    meta.exit_code = r.code;
    meta.output = r.output.slice(-8000);
    meta.passed = r.code === 0;
    if (r.error) meta.error = r.error;
    if (expectFail) meta.verdict = r.error ? "broken" : classifyTestRun(r.code === 0, r.output);
    meta.status = r.code === 0 ? "completed" : "failed";
    save(meta);
    running.delete(id);
  });
  return meta;
}

const running = new Map<string, { meta: DispatchMeta; pid?: number; runtime: Runtime }>();

export function stopStartCommand(id: string) {
  let state = null;
  try { state = readVerifyState(id); } catch { return; }
  const pid = state?.start_pid;
  if (!pid) return;
  try { updateVerifyState(id, (s) => { delete s.start_pid; delete s.start_pid_started_at; }); } catch { /* the kill below still runs */ }
  if (process.platform === "win32") { if (checkProcess(pid, state?.start_pid_started_at) === "alive") killTree(pid); return; }
  try { process.kill(-pid, "SIGKILL"); } catch { killTree(pid); }
}

export function cancelDispatch(requested: string, reason = "cancelled by user"): DispatchMeta {
  const m = readDispatchMeta(requested);
  const id = m.dispatch_id;
  if (!isRunning(m.status)) return m;
  const live = running.get(id);
  waiting.get(id)?.(reason);
  executionEvents.publish({ name: "execution.cancelled", executionId: id, worker: { platform: m.platform, model: m.model }, status: "cancelled", metadata: { ...m.request_metadata, plugin_id: m.plugin_id ?? PLUGIN_ID, project_root: m.project_root, task_id: m.task_id, kind: m.kind } });
  if (live) { live.meta.error = reason; live.runtime.kill(live.pid); return getDispatch(m.dispatch_id); } // the close handler finishes the record
  const who = m.pid ? checkProcess(m.pid, m.pid_started_at) : "dead";
  if (who === "alive") killTree(m.pid);
  m.status = "failed"; m.error = reason; m.finished_at = new Date().toISOString(); save(m);
  if (m.kind === "verify") stopStartCommand(id);
  return m;
}

function staleWithoutProcess(m: DispatchMeta): boolean {
  const graceMs = (loadConfig().dispatch_timeout_minutes + 1) * 60_000;
  return Date.now() - Date.parse(m.started_at) > graceMs;
}

export function getDispatch(requested: string): DispatchMeta {
  const m = readDispatchMeta(requested);
  const id = m.dispatch_id;
  if (m.queued && m.status === "in-flight" && !waiting.has(id)) {
    m.status = "failed"; m.error = "lost while queued: the dispatch server restarted before a place came free"; m.finished_at = new Date().toISOString(); save(m);
  }
  if (isRunning(m.status) && m.pid && !running.has(id)) { // sessions this process started finish via their own close handler
    const who = checkProcess(m.pid, m.pid_started_at);
    if (who !== "alive") { // owning process is gone and never wrote a result (e.g. the server restarted mid-run), or its pid now belongs to another process
      m.status = "failed";
      m.error = who === "reused" ? `process lost: pid ${m.pid} now belongs to a different process (the pid was reused), so the session is gone` : "process lost: dispatch server restarted or child died before reporting";
      m.finished_at = new Date().toISOString(); save(m);
      if (m.kind === "verify") stopStartCommand(id);
    }
  }
  if (m.status === "in-flight" && !m.pid && !m.queued && !running.has(id) && !waiting.has(id) && staleWithoutProcess(m)) {
    m.status = "failed"; m.error = "process lost: the dispatch never started a process (the dispatch server stopped while it was being set up)"; m.finished_at = new Date().toISOString(); save(m);
    if (m.kind === "verify") stopStartCommand(id);
  }
  if (m.kind === "verify" && isRunning(m.status)) overlayVerify(m, id);
  if (m.status === "in-flight") {
    const now = Date.now();
    const quietFor = Math.round((now - Date.parse(m.last_activity_at ?? m.started_at)) / 1000);
    (m as any).elapsed_seconds = Math.round((now - Date.parse(m.started_at)) / 1000);
    (m as any).quiet_seconds = quietFor; // 0 output is normal for some CLIs (they print once at the end), so this is a hint, not proof of a hang
  }
  return m;
}

function overlayVerify(m: DispatchMeta, id: string) {
  let state = null;
  try { state = readVerifyState(id); } catch { /* an unreadable file is read again on the next poll */ }
  const expired = expiredDeadline(m, state, Date.now());
  if (expired) {
    const live = running.get(id);
    (live?.runtime ?? localRuntime).kill(m.pid);
    m.status = "failed";
    m.error = redactSecrets(expired).text;
    if (live) { live.meta.error = m.error; return; }
    m.finished_at = new Date().toISOString();
    save(m);
    stopStartCommand(id);
    return;
  }
  m.status = effectiveStatus(m, state);
  const open = state ? openHandover(state) : null;
  if (open) { m.waiting_reason = redactSecrets(open.reason).text; m.waiting_since = open.requested_at; }
}
