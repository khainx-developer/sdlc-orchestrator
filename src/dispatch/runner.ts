import { spawn, execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync } from "node:fs";
import { join, extname, dirname, relative } from "node:path";
import { dispatchDir, writeDispatchRecord, readDispatchMeta, isRunning, type DispatchMeta, type RotationAttempt } from "../stores/dispatch-store.js";
import { readVerifyState, updateVerifyState, effectiveStatus, expiredDeadline, openHandover } from "../stores/verify-state.js";
import { workClock, type WorkClock } from "../core/work-clock.js";
import { loadConfig, projectConfig, repoSettings, redactSettings, requireModel } from "../config/config.js";
import { budgetStatus } from "../stores/budget.js";
import { redactForRepo, redactSecrets, scanFilesForSecrets } from "../config/redact.js";
import { restrictionsFor } from "../config/restrictions.js";
import { dispatchUsage, usageEntries } from "../stores/usage.js";
import { assertWithinCostLimit } from "../core/usage/usage.js";
import { trustCopilotFolder } from "../core/copilot-trust.js";
import { resolveExe, killTree, checkProcess, processStartTimeAsync } from "../core/process.js";
import { runE2eCommand } from "../core/e2e-run.js";
import { executionEvents, type ExecutionEvent } from "../core/events/bus.js";
import { installHookSubscriber } from "./hook-subscriber.js";
import { promptAccessRequest, resolvePlatform, detectLimit, type DispatchRequest } from "../core/adapters/platforms.js";
import { accessFor } from "./session-mode.js";
import { verifyAnalysis, codingResult, verifyCoding, verifyTestAuthoring, verifyE2e } from "./verify.js";
import { porcelainPath, fingerprintFile, hashFiles, touchedSince, snapshotFrozen, classifyTestRun } from "./guards.js";

const execFileP = promisify(execFile);

export type { DispatchMeta };

const MAX_CAPTURE = 16 * 1024 * 1024;
const keepTail = (s: string, max: number) => (s.length > max ? s.slice(-max) : s);

const save = writeDispatchRecord;

export async function git(cwd: string, ...args: string[]) {
  const { stdout } = await execFileP("git", args, { cwd });
  return stdout.trim();
}
async function statusLines(cwd: string, ...extra: string[]): Promise<string[]> {
  try {
    const { stdout } = await execFileP("git", ["status", "--porcelain", ...extra], { cwd, maxBuffer: 64 * 1024 * 1024 });
    return stdout.split(String.fromCharCode(10)).map((l) => l.trimEnd()).filter(Boolean);
  } catch { return []; }
}

async function porcelain(cwd: string): Promise<string[]> {
  return (await statusLines(cwd, "--untracked-files=all")).map(porcelainPath);
}

export async function changedFiles(cwd: string): Promise<string[]> {
  return (await statusLines(cwd, "--untracked-files=all")).map(porcelainPath);
}

async function porcelainAll(root: string, repos: string[]): Promise<string[]> {
  const perRepo = await Promise.all(repos.map(async (k) => {
    const prefix = relative(root, k).split("\\").join("/");
    return (await porcelain(k)).map((f) => (prefix ? `${prefix}/${f}` : f));
  }));
  return perRepo.flat();
}

export async function resolveBase(cwd: string, base: string): Promise<string> {
  for (const ref of [base, `origin/${base}`]) {
    try { await git(cwd, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`); return ref; } catch { /* try the next */ }
  }
  throw new Error(`base branch '${base}' does not exist in ${cwd} (neither locally nor as origin/${base}). Create or fetch it, or change the task's base with set_task_base.`);
}

export async function ensureBranch(cwd: string, branch: string, base?: string | null) {
  await git(cwd, "rev-parse", "--is-inside-work-tree");
  const current = await git(cwd, "rev-parse", "--abbrev-ref", "HEAD");
  if (current === branch) return;
  let exists = true;
  try { await git(cwd, "rev-parse", "--verify", `refs/heads/${branch}`); } catch { exists = false; }
  if (exists) await git(cwd, "checkout", branch);
  else if (base) await git(cwd, "checkout", "-b", branch, await resolveBase(cwd, base));
  else await git(cwd, "checkout", "-b", branch);
}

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
  kind: "analysis" | "coding" | "test-authoring" | "e2e" | "verify";
  session?: SessionHooks;
  task_id: string;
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
    metadata: { project_root: a.req.projectRoot, task_id: a.task_id, kind: a.kind }, ...more,
  };
}

export async function startAgentDispatch(a: StartArgs): Promise<DispatchMeta> {
  const cfg = loadConfig();
  if (!a.overrideBudget) {
    const b = budgetStatus(a.task_id, a.req.projectRoot);
    if (b?.exceeded && b.action === "block") throw new Error(`${b.message} Ask the human whether to continue; to go ahead pass override_budget=true, or raise the budget in config.json.`);
  }
  if (!a.overrideBudget) assertWithinCostLimit({ maxCostUsd: a.req.maxCostUsd, scope: { task_id: a.task_id } }, usageEntries());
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
  const writes = a.kind !== "analysis" && !verifying;
  const extraReadRoots = verifying && !a.req.extraReadRoots.includes(root) ? [...a.req.extraReadRoots, root] : a.req.extraReadRoots;
  const req = promptAccessRequest({ ...a.req, extraReadRoots, projectRoot: a.workDir ?? a.req.projectRoot, ...accessFor(verifying ? "verify" : writes ? "coding" : "analysis"), promptFile, restrictions: restrictionsFor(cfgRoot) }, platform, via);
  const inv = platform.build(req, override, promptArg);
  for (const f of inv.files ?? []) writeFileSync(f.path, f.content);
  const repos = a.repos ?? [root];
  const before = a.kind === "analysis" ? await porcelainAll(root, repos) : [];
  const fingerprintsBefore = Object.fromEntries(before.map((f) => [f, fingerprintFile(root, f)]));
  const dirtyBefore = writes ? await changedFiles(root) : [];
  const hashesBefore = writes ? hashFiles(root, dirtyBefore) : {};
  const settings = repoSettings(cfgRoot);
  const frozenSnapshot = a.frozenFiles?.length ? snapshotFrozen(root, a.frozenFiles, join(dispatchDir(id), "frozen")) : null;

  const meta: DispatchMeta = {
    dispatch_id: id, kind: a.kind, task_id: a.task_id, platform: platform.id, project_root: cfgRoot,
    status: "in-flight", started_at: new Date().toISOString(), skill_version: a.skill_version, branch: a.branch,
    worktree: a.workDir, prompt_chars: a.req.prompt.length, repo_instructions: a.repoInstructions, model: a.req.model ?? override.model, model_source: a.req.model ? (a.modelSource ?? "set") : override.model ? `platforms.${platform.id}.model` : "CLI default",
  };
  if (a.rotatedFrom?.length) meta.rotated_from = a.rotatedFrom;
  if (redaction && Object.keys(redaction.counts).length) meta.redacted = redaction.counts;
  if (inv.restrictions && (inv.restrictions.applied.length || inv.restrictions.not_enforced.length)) meta.restrictions = inv.restrictions;
  if (frozenSnapshot) { meta.frozen_files = a.frozenFiles; meta.frozen_backup = join(dispatchDir(id), "frozen"); }
  const persist = () => {
    if (verifying) for (const f of VERIFY_TEXT_FIELDS) if (meta[f]) meta[f] = redactSecrets(meta[f]!).text;
    save(meta);
  };
  let childPid: number | undefined;
  const clock = workClock(cfg.dispatch_timeout_minutes * 60_000, () => { meta.error = `timed out after ${cfg.dispatch_timeout_minutes} min`; killTree(childPid); });
  if (a.session) {
    clock.pause();
    try {
      await a.session.prepare(meta, { clock, kill: (reason) => { meta.error = reason; killTree(childPid); } });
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
  const child = spawn(exe, inv.args, { cwd, shell: isShim, windowsHide: true, stdio: ["pipe", "pipe", "pipe"], ...(a.session ? { env: { ...process.env, ...a.session.env(meta) } } : {}) });
  childPid = child.pid;
  meta.pid = child.pid;
  persist();
  executionEvents.publish(dispatchEvent("execution.started", a, meta, {}));
  if (child.pid) void processStartTimeAsync(child.pid).then((t) => { if (t && meta.status === "in-flight") { meta.pid_started_at = t; try { persist(); } catch { /* the final save carries it */ } } });

  let out = "", err = "", bytes = 0, lastSave = 0;
  const activity = (d: Buffer | string) => {
    bytes += d.length;
    const now = Date.now();
    if (now - lastSave < 10_000) return;
    lastSave = now;
    meta.last_activity_at = new Date(now).toISOString(); meta.output_bytes = bytes;
    meta.progress_tail = (out + err).replace(/\[[0-9;]*[A-Za-z]/g, "").trim().slice(-500); // what the CLI printed last, if it streams at all
    try { persist(); } catch { /* a heartbeat write must never kill the dispatch */ }
  };
  child.stdout.on("data", (d) => { out = keepTail(out + d, MAX_CAPTURE); activity(d); });
  child.stderr.on("data", (d) => { err = keepTail(err + d, MAX_CAPTURE); activity(d); });
  child.stdin.on("error", () => { /* the CLI exited before reading its prompt (EPIPE): its exit code and output tell the story */ });
  if (inv.stdin !== undefined) child.stdin.end(inv.stdin); else child.stdin.end();
  running.set(id, { meta, pid: child.pid });

  const finish = async (code: number | null, spawnErr?: Error) => {
    clock.stop();
    meta.output_bytes = bytes;
    const text = platform.parseOutput(out).trim();
    meta.finished_at = new Date().toISOString();
    meta.duration_ms = Date.parse(meta.finished_at) - Date.parse(meta.started_at);
    meta.exit_code = code;
    meta.output = text;
    const leaked = verifying ? redactSecrets(text) : redactForRepo(cfgRoot, text);
    if (leaked && Object.keys(leaked.counts).length) meta.secrets_in_output = leaked.counts;
    meta.usage = dispatchUsage(platform.parseUsage?.(out) ?? null, a.req.prompt.length, text.length);
    const over = budgetStatus(a.task_id, cfgRoot, meta.usage);
    if (over?.exceeded) meta.budget_warning = over.message;
    meta.stderr_tail = err.slice(-2000);
    if (spawnErr) meta.error = `could not start '${exe}': ${spawnErr.message}`;
    if (a.session) {
      try { await a.session.onFinish(meta, { code, text }); }
      catch (e: any) { meta.error = `verify finalize failed: ${String(e?.message ?? e)}`; }
    } else if (a.kind === "analysis") {
      const after = await porcelainAll(root, repos);
      Object.assign(meta, verifyAnalysis({ text, changed: after.filter((f) => fingerprintsBefore[f] !== fingerprintFile(root, f)) }));
    } else {
      const after = await changedFiles(root);
      const touched = touchedSince(root, hashesBefore, after);
      meta.files_changed = after;
      meta.files_touched = touched;
      const rs = redactSettings(cfgRoot);
      if (rs.redact_secrets) {
        const scan = scanFilesForSecrets(root, touched, rs.redact_extra);
        if (Object.keys(scan.found).length) meta.secrets_in_files = scan.found;
      }
      Object.assign(meta, codingResult(text, code));
      if (a.kind === "coding") Object.assign(meta, await verifyCoding({ root, cfgRoot, inWorktree: !!a.workDir, settings: a.scopeCheck ? { ...settings, scope_check: a.scopeCheck } : settings, touched, targetFiles: a.targetFiles, frozenFiles: a.frozenFiles, frozenSnapshot }));
      else if (a.kind === "e2e") Object.assign(meta, verifyE2e({ settings, touched, e2ePaths: a.e2ePaths ?? [] }));
      else Object.assign(meta, verifyTestAuthoring({ settings, touched, testPaths: a.testPaths, prior: meta }));
    }
    if (a.kind === "e2e" && a.e2eCommand && code === 0 && !meta.error && meta.scope_check !== "fail") {
      const r = await runE2eCommand(root, a.e2eCommand, cfg.dispatch_timeout_minutes * 60_000, (text) => redactForRepo(cfgRoot, text)?.text ?? text);
      Object.assign(meta, { e2e_command: a.e2eCommand, e2e_passed: r.passed, e2e_exit_code: r.exit_code, e2e_output: r.output });
    }
    meta.status = code === 0 && !meta.error && !meta.read_only_violation && !meta.frozen_test_violation && meta.scope_check !== "fail" ? "completed" : "failed";
    await rotateOnLimit(a, meta, code);
    persist();
    executionEvents.publish(dispatchEvent(meta.status === "completed" ? "execution.completed" : "execution.failed", a, meta, { status: meta.status, exitCode: code }));
    running.delete(id); // only now: until the final status is saved, a poll must not mistake this live record for a lost process
  };
  child.on("error", (e) => void finish(null, e));
  child.on("close", (code) => void finish(code));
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
  const child = spawn(command, { cwd: workDir ?? root, shell: true, windowsHide: true });
  meta.pid = child.pid;
  save(meta);
  let out = "";
  child.stdout.on("data", (d) => (out = keepTail(out + d, 64 * 1024)));
  child.stderr.on("data", (d) => (out = keepTail(out + d, 64 * 1024)));
  const finish = (code: number | null, e?: Error) => {
    meta.finished_at = new Date().toISOString();
    meta.duration_ms = Date.parse(meta.finished_at) - Date.parse(meta.started_at);
    meta.exit_code = code;
    meta.output = out.slice(-8000);
    meta.passed = code === 0;
    if (e) meta.error = e.message;
    if (expectFail) meta.verdict = e ? "broken" : classifyTestRun(code === 0, out);
    meta.status = code === 0 ? "completed" : "failed";
    save(meta);
  };
  child.on("error", (e) => finish(null, e));
  child.on("close", (c) => finish(c));
  return meta;
}

const running = new Map<string, { meta: DispatchMeta; pid?: number }>();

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
  executionEvents.publish({ name: "execution.cancelled", executionId: id, worker: { platform: m.platform, model: m.model }, status: "cancelled", metadata: { project_root: m.project_root, task_id: m.task_id, kind: m.kind } });
  if (live) { live.meta.error = reason; killTree(live.pid); return getDispatch(m.dispatch_id); } // the close handler finishes the record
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
    killTree(m.pid);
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
