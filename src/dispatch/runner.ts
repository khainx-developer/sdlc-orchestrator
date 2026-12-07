import { spawn, execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync } from "node:fs";
import { join, extname, dirname, relative } from "node:path";
import { dispatchDir, metaFile, readDispatchMeta, type DispatchMeta } from "../stores/dispatch-store.js";
import { loadConfig, projectConfig, repoSettings, redactSettings } from "../config/config.js";
import { budgetStatus } from "../stores/budget.js";
import { redactForRepo, scanFilesForSecrets } from "../config/redact.js";
import { restrictionsFor } from "../config/restrictions.js";
import { dispatchUsage } from "../stores/usage.js";
import { trustCopilotFolder } from "./copilot-trust.js";
import { resolveExe, killTree, checkProcess, processStartTimeAsync } from "./process.js";
import { runE2eCommand } from "./e2e-run.js";
import { checkHooks, fireHooks } from "../workflow/hooks.js";
import { promptAccessRequest, resolvePlatform, type DispatchRequest } from "./platforms.js";
import { verifyAnalysis, codingResult, verifyCoding, verifyTestAuthoring, verifyE2e } from "./verify.js";
import { porcelainPath, fingerprintFile, hashFiles, touchedSince, snapshotFrozen, classifyTestRun } from "./guards.js";

const execFileP = promisify(execFile);

export type { DispatchMeta };

/** Most output kept per stream of one session. */
const MAX_CAPTURE = 16 * 1024 * 1024;
const keepTail = (s: string, max: number) => (s.length > max ? s.slice(-max) : s);

function save(m: DispatchMeta) { writeFileSync(metaFile(m.dispatch_id), JSON.stringify(m, null, 2)); }

export async function git(cwd: string, ...args: string[]) {
  const { stdout } = await execFileP("git", args, { cwd });
  return stdout.trim();
}
/** `git status --porcelain` lines, untouched (the git() helper trims, which would eat the leading space of the first entry). */
async function statusLines(cwd: string, ...extra: string[]): Promise<string[]> {
  try {
    const { stdout } = await execFileP("git", ["status", "--porcelain", ...extra], { cwd, maxBuffer: 64 * 1024 * 1024 });
    return stdout.split(String.fromCharCode(10)).map((l) => l.trimEnd()).filter(Boolean);
  } catch { return []; }
}

async function porcelain(cwd: string): Promise<string[]> {
  return (await statusLines(cwd, "--untracked-files=all")).map(porcelainPath);
}

/** Every dirty file, untracked ones listed one by one (not collapsed to their folder), as paths relative to `cwd`. */
export async function changedFiles(cwd: string): Promise<string[]> {
  return (await statusLines(cwd, "--untracked-files=all")).map(porcelainPath);
}

/** Dirty files across repos, as paths relative to `root` (unprefixed for the root repo itself). */
async function porcelainAll(root: string, repos: string[]): Promise<string[]> {
  const perRepo = await Promise.all(repos.map(async (k) => {
    const prefix = relative(root, k).split("\\").join("/");
    return (await porcelain(k)).map((f) => (prefix ? `${prefix}/${f}` : f));
  }));
  return perRepo.flat();
}

/** A usable start point for a new branch: the local branch, else its origin copy. Throws a clear error when neither exists. */
export async function resolveBase(cwd: string, base: string): Promise<string> {
  for (const ref of [base, `origin/${base}`]) {
    try { await git(cwd, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`); return ref; } catch { /* try the next */ }
  }
  throw new Error(`base branch '${base}' does not exist in ${cwd} (neither locally nor as origin/${base}). Create or fetch it, or change the task's base with set_task_base.`);
}

/** Check out the task branch in place. A branch that does not exist yet is created from `base` when given, else from what is checked out. */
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

interface StartArgs {
  kind: "analysis" | "coding" | "test-authoring" | "e2e";
  task_id: string;
  platformId: string;
  req: Omit<DispatchRequest, "promptFile" | "mode">;
  skill_version?: string;
  branch?: string;
  /** repos whose dirty files an analysis session is checked against (a workspace has several); defaults to [req.projectRoot] */
  repos?: string[];
  /** coding: the plan's files/dirs/globs. Files this session touches outside them are reported (see scope_check in config) */
  targetFiles?: string[];
  /** coding: overrides the repo's scope_check for this session (a bug fix is always "fail") */
  scopeCheck?: "fail";
  /** coding: frozen test files this session must not change; a change fails the dispatch */
  frozenFiles?: string[];
  /** test-authoring: where the tests belong; the touched files inside become the frozen set, any others are scope violations */
  testPaths?: string[];
  /** e2e: the only folders the session may write to, and the command the server runs afterwards */
  e2ePaths?: string[];
  e2eCommand?: string;
  /** write sessions: run in this directory (the task's worktree) instead of req.projectRoot. Config is still looked up by req.projectRoot. */
  workDir?: string;
  /** go ahead although the task is over its budget (the human said so) */
  overrideBudget?: boolean;
  /** analysis: how repo instructions reached the session, recorded on the dispatch */
  repoInstructions?: DispatchMeta["repo_instructions"];
}

export async function startAgentDispatch(a: StartArgs): Promise<DispatchMeta> {
  const cfg = loadConfig();
  if (!a.overrideBudget) {
    const b = budgetStatus(a.task_id, a.req.projectRoot);
    if (b?.exceeded && b.action === "block") throw new Error(`${b.message} Ask the human whether to continue; to go ahead pass override_budget=true, or raise the budget in config.json.`);
  }
  // user hooks may refuse the session before anything is created or spent
  checkHooks("pre_dispatch", { project_root: a.req.projectRoot, task_id: a.task_id, stage: a.kind, platform: a.platformId });
  // last line of defence: secret-looking strings never reach the AI CLI (or the prompt file kept on disk) from the prompt this tool builds
  const redaction = redactForRepo(a.req.projectRoot, a.req.prompt);
  if (redaction) a = { ...a, req: { ...a.req, prompt: redaction.text } };
  const { platform, override } = resolvePlatform(a.platformId, cfg.platforms);
  if (platform.id === "copilot") { trustCopilotFolder(a.req.projectRoot); if (a.workDir) trustCopilotFolder(a.workDir); }
  const id = `d_${randomUUID().slice(0, 8)}`;
  mkdirSync(dispatchDir(id), { recursive: true });
  const promptFile = join(dispatchDir(id), "prompt.md");
  writeFileSync(promptFile, a.req.prompt);

  const exe = resolveExe(override.command ?? platform.command);
  const isShim = process.platform === "win32" && /\.(cmd|bat)$/i.test(exe);
  let via = override.prompt_via ?? platform.promptVia;
  if (via === "arg" && isShim) via = "file"; // shims go through cmd.exe, where multi-line args cannot be quoted safely
  // Windows caps a command line at ~32K chars (spawn ENAMETOOLONG); skill + learnings + repo instructions blow past that
  if (via === "arg" && a.req.prompt.length > 8000) via = "file";
  const promptArg = via === "file" ? `Read the file ${promptFile} and follow the instructions in it exactly.` : a.req.prompt;

  const cfgRoot = a.req.projectRoot; // identifies the repo in config.json, budgets and dispatch records
  const root = a.workDir ?? cfgRoot;  // where the session runs and where its changes are judged
  const writes = a.kind !== "analysis";
  const req = promptAccessRequest({ ...a.req, projectRoot: a.workDir ?? a.req.projectRoot, mode: writes ? "coding" : "analysis", promptFile, restrictions: restrictionsFor(cfgRoot) }, platform, via);
  const inv = platform.build(req, override, promptArg);
  for (const f of inv.files ?? []) writeFileSync(f.path, f.content);
  const repos = a.repos ?? [root];
  // analysis: remember each dirty file's fingerprint, so a second edit to a file that was already dirty is caught too
  const before = a.kind === "analysis" ? await porcelainAll(root, repos) : [];
  const fingerprintsBefore = Object.fromEntries(before.map((f) => [f, fingerprintFile(root, f)]));
  // write sessions: remember what was already dirty (earlier attempts, frozen tests) so only THIS session's changes are judged
  const dirtyBefore = writes ? await changedFiles(root) : [];
  const hashesBefore = writes ? hashFiles(root, dirtyBefore) : {};
  const settings = repoSettings(cfgRoot);
  const frozenSnapshot = a.frozenFiles?.length ? snapshotFrozen(root, a.frozenFiles, join(dispatchDir(id), "frozen")) : null;

  const meta: DispatchMeta = {
    dispatch_id: id, kind: a.kind, task_id: a.task_id, platform: platform.id, project_root: cfgRoot,
    status: "in-flight", started_at: new Date().toISOString(), skill_version: a.skill_version, branch: a.branch,
    worktree: a.workDir, prompt_chars: a.req.prompt.length, repo_instructions: a.repoInstructions, model: a.req.model ?? override.model,
  };
  if (redaction && Object.keys(redaction.counts).length) meta.redacted = redaction.counts;
  if (inv.restrictions && (inv.restrictions.applied.length || inv.restrictions.not_enforced.length)) meta.restrictions = inv.restrictions;
  if (frozenSnapshot) { meta.frozen_files = a.frozenFiles; meta.frozen_backup = join(dispatchDir(id), "frozen"); }
  const child = spawn(exe, inv.args, { cwd: root, shell: isShim, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  meta.pid = child.pid;
  save(meta);
  // read in the background (Windows needs about a third of a second); the next heartbeat or the final save keeps it. A session that
  // already finished is left alone.
  if (child.pid) void processStartTimeAsync(child.pid).then((t) => { if (t && meta.status === "in-flight") { meta.pid_started_at = t; try { save(meta); } catch { /* the final save carries it */ } } });

  let out = "", err = "", bytes = 0, lastSave = 0;
  // a long or chatty session must not grow memory without bound; keep the tail (Claude's JSON envelope is far smaller than the cap)
  const activity = (d: Buffer | string) => {
    bytes += d.length;
    const now = Date.now();
    if (now - lastSave < 10_000) return;
    lastSave = now;
    meta.last_activity_at = new Date(now).toISOString(); meta.output_bytes = bytes;
    meta.progress_tail = (out + err).replace(/\[[0-9;]*[A-Za-z]/g, "").trim().slice(-500); // what the CLI printed last, if it streams at all
    try { save(meta); } catch { /* a heartbeat write must never kill the dispatch */ }
  };
  child.stdout.on("data", (d) => { out = keepTail(out + d, MAX_CAPTURE); activity(d); });
  child.stderr.on("data", (d) => { err = keepTail(err + d, MAX_CAPTURE); activity(d); });
  child.stdin.on("error", () => { /* the CLI exited before reading its prompt (EPIPE): its exit code and output tell the story */ });
  if (inv.stdin !== undefined) child.stdin.end(inv.stdin); else child.stdin.end();
  running.set(id, { meta, pid: child.pid });

  const timer = setTimeout(() => { meta.error = `timed out after ${cfg.dispatch_timeout_minutes} min`; killTree(child.pid); }, cfg.dispatch_timeout_minutes * 60_000);
  const finish = async (code: number | null, spawnErr?: Error) => {
    clearTimeout(timer);
    meta.output_bytes = bytes;
    const text = platform.parseOutput(out).trim();
    meta.finished_at = new Date().toISOString();
    meta.duration_ms = Date.parse(meta.finished_at) - Date.parse(meta.started_at);
    meta.exit_code = code;
    meta.output = text;
    const leaked = redactForRepo(cfgRoot, text);
    if (leaked && Object.keys(leaked.counts).length) meta.secrets_in_output = leaked.counts;
    meta.usage = dispatchUsage(platform.parseUsage?.(out) ?? null, a.req.prompt.length, text.length);
    const over = budgetStatus(a.task_id, cfgRoot, meta.usage);
    if (over?.exceeded) meta.budget_warning = over.message;
    meta.stderr_tail = err.slice(-2000);
    if (spawnErr) meta.error = `could not start '${exe}': ${spawnErr.message}`;
    if (a.kind === "analysis") {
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
    // e2e: the server runs the command itself, but only on a session that finished cleanly inside its scope
    if (a.kind === "e2e" && a.e2eCommand && code === 0 && !meta.error && meta.scope_check !== "fail") {
      const r = await runE2eCommand(root, a.e2eCommand, cfgRoot, cfg.dispatch_timeout_minutes * 60_000);
      Object.assign(meta, { e2e_command: a.e2eCommand, e2e_passed: r.passed, e2e_exit_code: r.exit_code, e2e_output: r.output });
    }
    meta.status = code === 0 && !meta.error && !meta.read_only_violation && !meta.frozen_test_violation && meta.scope_check !== "fail" ? "completed" : "failed";
    save(meta);
    void fireHooks("post_dispatch", { project_root: cfgRoot, task_id: a.task_id, stage: a.kind, dispatch_id: id, platform: platform.id, status: meta.status, exit_code: code });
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

/** sessions started by this server process; lets cancel set the reason before the close handler records the failure */
const running = new Map<string, { meta: DispatchMeta; pid?: number }>();

/** Stop an in-flight dispatch and record it as failed ("cancelled") so the task can be retried. Works after a server restart too (kills by pid). */
export function cancelDispatch(id: string, reason = "cancelled by user"): DispatchMeta {
  const m = readDispatchMeta(id);
  if (m.status !== "in-flight") return m;
  const live = running.get(id);
  if (live) { live.meta.error = reason; killTree(live.pid); return getDispatch(id); } // the close handler finishes the record
  // after a restart only the pid is left: never kill a stranger that was given the same pid
  const who = m.pid ? checkProcess(m.pid, m.pid_started_at) : "dead";
  if (who === "alive") killTree(m.pid);
  m.status = "failed"; m.error = reason; m.finished_at = new Date().toISOString(); save(m);
  return m;
}

export function getDispatch(id: string): DispatchMeta {
  const m = readDispatchMeta(id);
  if (m.status === "in-flight" && m.pid && !running.has(id)) { // sessions this process started finish via their own close handler
    const who = checkProcess(m.pid, m.pid_started_at);
    if (who !== "alive") { // owning process is gone and never wrote a result (e.g. the server restarted mid-run), or its pid now belongs to another process
      m.status = "failed";
      m.error = who === "reused" ? `process lost: pid ${m.pid} now belongs to a different process (the pid was reused), so the session is gone` : "process lost: dispatch server restarted or child died before reporting";
      m.finished_at = new Date().toISOString(); save(m);
    }
  }
  if (m.status === "in-flight") {
    const now = Date.now();
    const quietFor = Math.round((now - Date.parse(m.last_activity_at ?? m.started_at)) / 1000);
    (m as any).elapsed_seconds = Math.round((now - Date.parse(m.started_at)) / 1000);
    (m as any).quiet_seconds = quietFor; // 0 output is normal for some CLIs (they print once at the end), so this is a hint, not proof of a hang
  }
  return m;
}
