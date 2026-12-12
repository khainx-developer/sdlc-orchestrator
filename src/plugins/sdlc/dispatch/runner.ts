import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { dispatchDir, writeDispatchRecord, readDispatchMeta, isRunning, type DispatchMeta, type RotationAttempt } from "../stores/dispatch-store.js";
import { PLUGIN_ID } from "../stores/dispatch-record.js";
import { readVerifyState, updateVerifyState, effectiveStatus, expiredDeadline, openHandover } from "../stores/verify-state.js";
import { workClock, type WorkClock } from "../../../ai-runtime-adapter/runtime/work-clock.js";
import { loadConfig, projectConfig, repoSettings, requireModel } from "../../../config/config.js";
import { budgetStatus } from "../stores/budget.js";
import { redactForRepo, redactSecrets } from "../../../config/redact.js";
import { restrictionsFor } from "../../../config/restrictions.js";
import { dispatchUsage, usageEntries } from "../stores/usage.js";
import { assertWithinCostLimit } from "../../../ai-factory-core/usage/usage.js";
import { localRuntime } from "../../../ai-runtime-adapter/runtime/local.js";
import type { Runtime } from "../../../ai-runtime-adapter/runtime/runtime.js";
import { execute, type ExecutionOutcome } from "../../../ai-factory-core/execution/execute.js";
import { runCommand } from "../../../ai-factory-core/execution/run-command.js";
import { snapshotBefore, runChecks } from "./pipeline.js";
import { trustCopilotFolder } from "../../../ai-runtime-adapter/platforms/copilot-trust.js";
import { resolveExe, killTree, checkProcess } from "../../../ai-runtime-adapter/runtime/process.js";
import { executionEvents, type ExecutionEvent } from "../../../ai-factory-core/events/bus.js";
import { installHookSubscriber } from "./hook-subscriber.js";
import { promptAccessRequest, resolvePlatform, detectLimit, type DispatchRequest, type Permission } from "../../../ai-runtime-adapter/platforms/platforms.js";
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
  idempotencyKey?: string;
  pluginId?: string;
  requestMetadata?: Record<string, unknown>;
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
  if (!a.overrideBudget) {
    const b = a.task_id ? budgetStatus(a.task_id, a.req.projectRoot) : null;
    if (b?.exceeded && b.action === "block") throw new Error(`${b.message} Ask the human whether to continue; to go ahead pass override_budget=true, or raise the budget in config.json.`);
  }
  if (!a.overrideBudget) assertWithinCostLimit({ maxCostUsd: a.req.maxCostUsd, scope: costScope(a) }, usageEntries());
  const { override: platformOverride } = resolvePlatform(a.platformId, cfg.platforms);
  if (requireModel(a.req.projectRoot) && !(a.req.model ?? platformOverride.model)) {
    throw new Error(`no model is set for this ${a.kind} session on ${a.platformId}, and require_model is on, so the CLI default is not allowed. Set one: config set <role>.model_group <group> (groups add ...) or config set <role>.model <name> [--repo <path>], or name a model on the call. To allow the CLI default, turn require_model off.`);
  }
  executionEvents.publish(dispatchEvent("execution.queued", a, undefined, {}));
  const id = `d_${randomUUID().slice(0, 8)}`;
  if (a.session) a = { ...a, req: { ...a.req, prompt: a.session.prompt(id) } };
  const redaction = redactForRepo(a.req.projectRoot, a.req.prompt);
  if (redaction) a = { ...a, req: { ...a.req, prompt: redaction.text } };
  const { platform, override } = resolvePlatform(a.platformId, cfg.platforms);
  if (platform.id === "copilot") { trustCopilotFolder(a.req.projectRoot); if (a.workDir) trustCopilotFolder(a.workDir); }
  mkdirSync(dispatchDir(id), { recursive: true });
  const promptFile = join(dispatchDir(id), "prompt.md");
  writeFileSync(promptFile, a.req.prompt);

  const exe = resolveExe(override.command ?? platform.command);
  const isShim = process.platform === "win32" && /\.(cmd|bat)$/i.test(exe);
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
  const req = promptAccessRequest({ ...a.req, extraReadRoots, projectRoot: a.workDir ?? a.req.projectRoot, ...accessFor(verifying ? "verify" : grantsWrite ? "coding" : "analysis"), promptFile, restrictions: restrictionsFor(cfgRoot) }, platform, via);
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
  const runtime = a.runtime ?? localRuntime;
  let childPid: number | undefined;
  const timeoutMinutes = a.timeoutMs ? a.timeoutMs / 60_000 : cfg.dispatch_timeout_minutes;
  const clock = workClock(timeoutMinutes * 60_000, () => { meta.error = `timed out after ${timeoutMinutes} min`; runtime.kill(childPid); });
  if (a.session) {
    clock.pause();
    try {
      await a.session.prepare(meta, { clock, kill: (reason) => { meta.error = reason; runtime.kill(childPid); } });
    } catch (e: any) {
      clock.stop();
      meta.status = "failed";
      meta.error = redactSecrets(String(e?.message ?? e)).text;
      meta.finished_at = new Date().toISOString();
      persist();
      throw e;
    }
    clock.resume();
  }
  const cwd = a.session?.cwd ?? root;
  if (a.session) mkdirSync(cwd, { recursive: true });
  let lastSave = 0;
  const proc = execute(runtime, { command: exe, args: inv.args, cwd, shell: isShim, stdin: inv.stdin, ...(a.session ? { env: { ...process.env, ...a.session.env(meta) } } : {}) }, {
    maxCapture: MAX_CAPTURE,
    onData: (snap) => {
      const now = Date.now();
      if (now - lastSave < 10_000) return;
      lastSave = now;
      meta.last_activity_at = new Date(now).toISOString(); meta.output_bytes = snap.bytes;
      meta.progress_tail = (snap.stdout + snap.stderr).replace(/\[[0-9;]*[A-Za-z]/g, "").trim().slice(-500); // what the CLI printed last, if it streams at all
      try { persist(); } catch { /* a heartbeat write must never kill the dispatch */ }
    },
  });
  childPid = proc.pid;
  meta.pid = proc.pid;
  persist();
  executionEvents.publish(dispatchEvent("execution.started", a, meta, {}));
  if (proc.pid) void runtime.startedAt(proc.pid).then((t) => { if (t && meta.status === "in-flight") { meta.pid_started_at = t; try { persist(); } catch { /* the final save carries it */ } } });
  running.set(id, { meta, pid: proc.pid, runtime });

  const finish = async (o: ExecutionOutcome) => {
    const { code, spawnError: spawnErr } = o;
    clock.stop();
    meta.output_bytes = o.bytes;
    const text = platform.parseOutput(o.stdout).trim();
    meta.finished_at = new Date().toISOString();
    meta.duration_ms = Date.parse(meta.finished_at) - Date.parse(meta.started_at);
    meta.exit_code = code;
    meta.output = text;
    const leaked = verifying ? redactSecrets(text) : redactForRepo(cfgRoot, text);
    if (leaked && Object.keys(leaked.counts).length) meta.secrets_in_output = leaked.counts;
    meta.usage = dispatchUsage(platform.parseUsage?.(o.stdout) ?? null, a.req.prompt.length, text.length);
    const over = a.task_id ? budgetStatus(a.task_id, cfgRoot, meta.usage) : null;
    if (over?.exceeded) meta.budget_warning = over.message;
    meta.stderr_tail = o.stderr.slice(-2000);
    if (spawnErr) meta.error = `could not start '${exe}': ${spawnErr.message}`;
    await runChecks({ a, meta, code, text, root, cfgRoot, repos, settings, pre, writes, timeoutMinutes });
    meta.status = code === 0 && !meta.error && !meta.read_only_violation && !meta.frozen_test_violation && meta.scope_check !== "fail" ? "completed" : "failed";
    await rotateOnLimit(a, meta, code);
    persist();
    executionEvents.publish(dispatchEvent(meta.status === "completed" ? "execution.completed" : "execution.failed", a, meta, { status: meta.status, exitCode: code }));
    running.delete(id); // only now: until the final status is saved, a poll must not mistake this live record for a lost process
  };
  void proc.done.then(finish);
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
  executionEvents.publish({ name: "execution.cancelled", executionId: id, worker: { platform: m.platform, model: m.model }, status: "cancelled", metadata: { ...m.request_metadata, plugin_id: m.plugin_id ?? PLUGIN_ID, project_root: m.project_root, task_id: m.task_id, kind: m.kind } });
  if (live) { live.meta.error = reason; live.runtime.kill(live.pid); return getDispatch(m.dispatch_id); } // the close handler finishes the record
  const who = m.pid ? checkProcess(m.pid, m.pid_started_at) : "dead";
  if (who === "alive") killTree(m.pid);
  m.status = "failed"; m.error = reason; m.finished_at = new Date().toISOString(); save(m);
  if (m.kind === "verify") stopStartCommand(id);
  return m;
}

export function getDispatch(requested: string): DispatchMeta {
  const m = readDispatchMeta(requested);
  const id = m.dispatch_id;
  if (isRunning(m.status) && m.pid && !running.has(id)) { // sessions this process started finish via their own close handler
    const who = checkProcess(m.pid, m.pid_started_at);
    if (who !== "alive") { // owning process is gone and never wrote a result (e.g. the server restarted mid-run), or its pid now belongs to another process
      m.status = "failed";
      m.error = who === "reused" ? `process lost: pid ${m.pid} now belongs to a different process (the pid was reused), so the session is gone` : "process lost: dispatch server restarted or child died before reporting";
      m.finished_at = new Date().toISOString(); save(m);
      if (m.kind === "verify") stopStartCommand(id);
    }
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
