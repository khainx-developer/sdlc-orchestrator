import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { dataDir, normRoot } from "../../../shared/paths.js";
import { loadConfig, verifySettings, modelFor, rolePlatform } from "../../../config/config.js";
import { memberPlan } from "./context.js";
import { redactSecrets } from "../../../config/redact.js";
import { dispatchDir, isRunning, readDispatchMeta, type DispatchMeta } from "../stores/dispatch-store.js";
import { ensureProfileDir, evidenceDir, expiredDeadline, openHandover, profileDir, readVerifyState, updateVerifyState, verifyFile, type VerifyState } from "../stores/verify-state.js";
import { hashFiles, touchedSince } from "./guards.js";
import { processStartTimeAsync } from "../../../ai-factory-core/client.js";
import { startBackground } from "../../../ai-factory-core/client.js";
import { mcpClientPlatforms, resolvePlatform } from "../../../ai-factory-core/client.js";
import { bundledSkillsDir, extractArtifact, loadSkill, verifyPrompt } from "./prompt.js";
import { prepareWorkDir } from "./checkout.js";
import { changedFiles, getDispatch, git, startAgentDispatch, stopStartCommand, type SessionControl, type SessionHooks } from "./runner.js";
import { requireGitRepo } from "./target.js";
import { checkVerification } from "../stores/verification-doc.js";

export type Actor = string;

export interface VerifyReader {
  verifyContext(task_id: string): { criteria: string[]; requirement_version: number; autonomous: boolean };
}

export interface StartVerifyArgs {
  task_id: string;
  project_root: string;
  branch: string;
  base_branch?: string;
  platform?: string;
  model?: string;
  override_budget?: boolean;
  reader: VerifyReader;
  intervalMs?: number;
  readyTimeoutMs?: number;
}

const DEVELOPER_ONLY = "only the developer can signal done, with `sdlc-orchestrator verify done <dispatch-id>`";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const oneLine = (s: string, max: number) => redactSecrets(s).text.replace(/\s+/g, " ").trim().slice(0, max);
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

function requireDeveloper(actor: Actor) {
  if (actor !== "developer") throw new Error(DEVELOPER_ONLY);
}

function liveSession(id: string): DispatchMeta {
  let m: DispatchMeta;
  try { m = readDispatchMeta(id); } catch { throw new Error(`no verify session ${id}`); }
  if (m.kind !== "verify" || !existsSync(verifyFile(id))) throw new Error(`dispatch ${id} is not a verify session`);
  if (!isRunning(m.status)) throw new Error(`verify session ${id} is not running`);
  return m;
}

function requireKey(id: string, key: string): VerifyState {
  const s = readVerifyState(id);
  const a = Buffer.from(sha256(String(key ?? "")), "hex");
  const b = Buffer.from(s?.key_sha256 ?? "", "hex");
  if (!s || a.length !== b.length || !timingSafeEqual(a, b)) throw new Error("wrong session key");
  return s;
}

export const HANDOVER_REPOLL_MS = 120_000;

export function requestHandover(id: string, key: string, reason: string): { handover: number } {
  requireKey(id, key);
  liveSession(id);
  const text = oneLine(reason ?? "", 300);
  if (!text) throw new Error("a handover needs a reason");
  let n = 0;
  updateVerifyState(id, (s) => {
    const open = openHandover(s);
    if (open && open.reason === text) { n = open.n; return; }
    if (open) throw new Error("a handover is already open: wait for the developer to finish it");
    const last = s.handovers[s.handovers.length - 1];
    if (last && last.outcome === "done" && last.reason === text && Date.now() - Date.parse(last.done_at ?? "") < HANDOVER_REPOLL_MS) { n = last.n; return; }
    n = s.handovers.length + 1;
    s.handovers.push({ n, reason: text, requested_at: new Date().toISOString(), outcome: "open" });
  });
  return { handover: n };
}

export async function awaitHandover(id: string, key: string, n: number, maxMs: number): Promise<{ state: "done" | "still_waiting" | "timed_out" | "cancelled"; note?: string }> {
  const end = Date.now() + maxMs;
  for (;;) {
    const s = requireKey(id, key);
    const h = s.handovers.find((x) => x.n === n);
    if (!h) throw new Error(`no handover ${n}`);
    if (h.outcome !== "open") return { state: h.outcome, note: h.note };
    let running = true;
    try { running = isRunning(readDispatchMeta(id).status); } catch { running = false; }
    if (!running) return { state: "cancelled" };
    if (Date.now() >= end) return { state: "still_waiting" };
    await sleep(Math.min(50, Math.max(1, end - Date.now())));
  }
}

export async function checkpoint(id: string, key: string, maxMs: number): Promise<{ state: "go" | "still_paused" | "stop" }> {
  const end = Date.now() + maxMs;
  for (;;) {
    const s = requireKey(id, key);
    let running = true;
    try { running = isRunning(readDispatchMeta(id).status); } catch { running = false; }
    if (!running) return { state: "stop" };
    if (!s.paused) return { state: "go" };
    if (Date.now() >= end) return { state: "still_paused" };
    await sleep(Math.min(50, Math.max(1, end - Date.now())));
  }
}

export function signalHandoverDone(id: string, actor: Actor, note?: string): void {
  requireDeveloper(actor);
  liveSession(id);
  updateVerifyState(id, (s) => {
    const open = openHandover(s);
    if (!open) throw new Error("no open handover to finish");
    open.outcome = "done";
    open.done_at = new Date().toISOString();
    if (note) open.note = oneLine(note, 300);
  });
}

export function pauseVerify(id: string, actor: Actor): void {
  requireDeveloper(actor);
  liveSession(id);
  updateVerifyState(id, (s) => {
    if (openHandover(s)) throw new Error("the session is waiting for the developer; finish the handover with `sdlc-orchestrator verify done` instead of pausing");
    if (s.paused) throw new Error("the session is already paused");
    s.paused = true;
    s.paused_at = new Date().toISOString();
  });
}

export function resumeVerify(id: string, actor: Actor): void {
  requireDeveloper(actor);
  liveSession(id);
  updateVerifyState(id, (s) => {
    if (!s.paused) throw new Error("the session is not paused");
    s.waited_ms += Math.max(0, Date.now() - Date.parse(s.paused_at ?? new Date().toISOString()));
    s.paused = false;
  });
}

export function clearProfile(projectRoot: string): { cleared: boolean; path: string } {
  const dir = join(dataDir(), "dispatches");
  const mine = normRoot(projectRoot);
  if (existsSync(dir)) {
    for (const id of readdirSync(dir)) {
      if (!/^d_[0-9a-f]{8}$/.test(id)) continue;
      try {
        const m = getDispatch(id);
        if (m.kind === "verify" && isRunning(m.status) && normRoot(m.project_root) === mine)
          throw new Error(`verify session ${id} is running in this repo; wait for it to finish or cancel it before clearing the profile`);
      } catch (e: any) {
        if (/is running in this repo/.test(String(e?.message))) throw e;
      }
    }
  }
  const path = profileDir(projectRoot);
  const cleared = existsSync(path);
  rmSync(path, { recursive: true, force: true });
  return { cleared, path };
}

async function reachable(url: string): Promise<boolean> {
  try { await fetch(url, { signal: AbortSignal.timeout(2000), redirect: "manual" }); return true; } catch { return false; }
}

function startLogTail(file: string): string {
  try { return redactSecrets(readFileSync(file, "utf8")).text.slice(-500).trim(); } catch { return ""; }
}

function waitedMs(s: VerifyState | null, endIso: string): number {
  if (!s) return 0;
  const end = Date.parse(endIso);
  const handovers = s.handovers.reduce((sum, h) => sum + Math.max(0, (h.done_at ? Date.parse(h.done_at) : end) - Date.parse(h.requested_at)), 0);
  const pausing = s.paused && s.paused_at ? Math.max(0, end - Date.parse(s.paused_at)) : 0;
  return handovers + s.waited_ms + pausing;
}

function safeUrl(raw: string): string {
  try {
    const u = new URL(raw);
    u.username = "";
    u.password = "";
    u.search = "";
    u.hash = "";
    return redactSecrets(u.toString()).text;
  } catch { return redactSecrets(raw).text; }
}

export function runningVerifySessions(): DispatchMeta[] {
  const dir = join(dataDir(), "dispatches");
  if (!existsSync(dir)) return [];
  const out: DispatchMeta[] = [];
  for (const id of readdirSync(dir)) {
    if (!/^d_[0-9a-f]{8}$/.test(id)) continue;
    try {
      const m = getDispatch(id);
      if (m.kind === "verify" && isRunning(m.status)) out.push(m);
    } catch { /* not a readable dispatch */ }
  }
  return out;
}

function skillBody(): string | undefined {
  try { return loadSkill("verification", loadConfig().skills_dir ?? bundledSkillsDir).body; } catch { return undefined; }
}

async function preChecks(a: StartVerifyArgs) {
  if (process.env.SDLC_AUTOPILOT) throw new Error("verify is not available in autopilot");
  let ctx: ReturnType<VerifyReader["verifyContext"]> | null = null;
  let noCriteria: unknown = null;
  try { ctx = a.reader.verifyContext(a.task_id); } catch (e) { noCriteria = e; }
  if (ctx?.autonomous) throw new Error("verify is not available in autopilot");
  const settings = verifySettings(a.project_root);
  if (!settings.url) throw new Error(`verify_url is not set for ${a.project_root}: sdlc-orchestrator config set verify_url <url> --repo ${a.project_root}`);
  if (a.branch === "main" || a.branch === "master") throw new Error(`verify refuses the '${a.branch}' branch: verify a task branch`);
  requireGitRepo(a.project_root);
  try { await git(a.project_root, "rev-parse", "--verify", "--quiet", `refs/heads/${a.branch}`); }
  catch { throw new Error(`branch '${a.branch}' does not exist in ${a.project_root}: verify only checks a branch that already exists`); }
  if (!ctx) throw noCriteria;
  const cfg = loadConfig();
  const members = memberPlan(a.project_root, "verify", a, () => ({ platform: a.platform ?? rolePlatform(a.project_root, "verify") ?? cfg.default_platform, model: modelFor(a.project_root, "verify", a.model) }));
  const capable = members.filter((m) => resolvePlatform(m.platform, cfg.platforms ?? {}).platform.mcp_client);
  const member = capable[0] ?? members[0];
  const platformId = member.platform;
  const { platform } = resolvePlatform(platformId, cfg.platforms ?? {});
  if (!platform.mcp_client) throw new Error(`platform '${platformId}' cannot drive a browser through MCP. Platforms that can: ${mcpClientPlatforms(cfg.platforms ?? {}).join(", ") || "none"}. Declare platforms.<id>.mcp_client in config.json for your own.`);
  return { ctx, settings: { ...settings, url: settings.url }, platformId, model: member.model };
}

export async function startVerify(a: StartVerifyArgs) {
  const { ctx, settings, platformId, model } = await preChecks(a);
  const workDir = await prepareWorkDir(a.project_root, a.branch, a.task_id, a.base_branch);
  const intervalMs = a.intervalMs ?? 1000;
  const readyTimeoutMs = a.readyTimeoutMs ?? 120_000;
  const key = randomBytes(24).toString("hex");
  const label = basename(normRoot(a.project_root));
  const skill = skillBody();

  let id = "";
  let evidence = "";
  let profile = "";
  let watcher: NodeJS.Timeout | null = null;
  let baselineHead = "";
  let baselineHashes: Record<string, string> = {};
  let expiryHandled = false;

  const stopAll = () => {
    if (watcher) clearInterval(watcher);
    watcher = null;
    if (id) stopStartCommand(id);
  };

  const tick = (meta: DispatchMeta, ctl: SessionControl) => {
    let state: VerifyState | null = null;
    try { state = readVerifyState(id); } catch { return; }
    const blocked = !!state && (!!openHandover(state) || state.paused);
    if (blocked) ctl.clock.pause(); else ctl.clock.resume();
    if (expiryHandled) return;
    const expired = expiredDeadline(meta, state, Date.now());
    if (!expired) return;
    expiryHandled = true;
    try {
      updateVerifyState(id, (s) => {
        const open = openHandover(s);
        if (open) open.outcome = "timed_out";
        s.paused = false;
      });
    } catch { /* the kill below still ends the session */ }
    ctl.kill(redactSecrets(expired).text);
  };

  const hooks: SessionHooks = {
    cwd: "",
    prompt(dispatchId) {
      id = dispatchId;
      evidence = evidenceDir(a.task_id, id);
      hooks.cwd = join(dispatchDir(id), "work");
      return verifyPrompt({ projectRoot: workDir, branch: a.branch, url: settings.url, headed: settings.headed, criteria: ctx.criteria, evidenceDir: evidence, profileLabel: label, skillBody: skill });
    },
    mcp() {
      profile = ensureProfileDir(a.project_root);
      const args = ["-y", "@playwright/mcp@latest", "--user-data-dir", profile, "--output-dir", evidence, ...(settings.headed ? [] : ["--headless"])];
      return {
        servers: { playwright: { command: "npx", args } },
        allow: [{ server: "playwright" }, { server: "dispatch", tool: "verify_request_handover" }, { server: "dispatch", tool: "verify_checkpoint" }],
        deny: [{ server: "workflow-state" }],
      };
    },
    env() {
      return {
        SDLC_VERIFY_DISPATCH_ID: id,
        SDLC_VERIFY_KEY: key,
        SDLC_VERIFY_OUTPUT_DIR: evidence,
        SDLC_VERIFY_PROFILE_DIR: profile,
        SDLC_VERIFY_HEADED: settings.headed ? "1" : "0",
      };
    },
    async prepare(meta, ctl) {
      try {
        mkdirSync(evidence, { recursive: true });
        profile = ensureProfileDir(a.project_root);
        const logFile = join(dispatchDir(id), "start.log");
        if (settings.start_command) {
          const { pid } = startBackground({ command: settings.start_command, args: [], shell: true, cwd: workDir, logFile, detached: process.platform !== "win32", unref: false });
          const startedAt = pid ? await processStartTimeAsync(pid) : null;
          updateVerifyState(id, (s) => { s.start_pid = pid; if (startedAt) s.start_pid_started_at = startedAt; });
        }
        const end = Date.now() + readyTimeoutMs;
        let ready = await reachable(settings.url);
        while (!ready && Date.now() < end) { await sleep(200); ready = await reachable(settings.url); }
        if (!ready) {
          const tail = startLogTail(logFile);
          throw new Error(`the app at ${safeUrl(settings.url)} did not answer within ${Math.round(readyTimeoutMs / 1000)} s. ${settings.start_command ? `Check verify_start_command (${redactSecrets(settings.start_command).text})` : "Set verify_start_command (sdlc-orchestrator config set verify_start_command <command> --repo <path>) or start the app yourself"}.${tail ? ` Start log tail: ${tail}` : ""}`);
        }
        const dirty = await changedFiles(workDir);
        baselineHashes = hashFiles(workDir, dirty);
        baselineHead = await git(workDir, "rev-parse", "HEAD");
        updateVerifyState(id, (s) => { s.key_sha256 = sha256(key); });
        meta.verify = {
          url: safeUrl(settings.url), headed: settings.headed, criteria: ctx.criteria.map((c) => redactSecrets(c).text), requirement_version: ctx.requirement_version,
          evidence_dir: evidence, profile_label: label, handover_count: 0, handover_timeout_minutes: settings.handover_timeout_minutes,
        };
        watcher = setInterval(() => tick(meta, ctl), intervalMs);
      } catch (e) {
        stopAll();
        throw e;
      }
    },
    async onFinish(meta, r) {
      if (watcher) clearInterval(watcher);
      watcher = null;
      try {
        const touched = touchedSince(workDir, baselineHashes, await changedFiles(workDir));
        const head = await git(workDir, "rev-parse", "HEAD");
        const failures: string[] = [];
        if (touched.length) failures.push(`verify session changed repo files: ${touched.join(", ")}`);
        if (head !== baselineHead) failures.push(`verify session changed HEAD from ${baselineHead.slice(0, 8)} to ${head.slice(0, 8)}`);
        if (failures.length) {
          meta.scope_violation = touched;
          meta.scope_check = "fail";
          meta.error = redactSecrets(failures.join("; ")).text;
        }
      } catch (e: any) {
        meta.error ??= `verify scope check failed: ${redactSecrets(String(e?.message ?? e)).text}`;
      } finally {
        stopAll();
      }
      let state: VerifyState | null = null;
      try { state = readVerifyState(id); } catch { /* the document check below reports what it can */ }
      const open = state ? openHandover(state) : null;
      if (open) {
        try { updateVerifyState(id, (s) => { const o = openHandover(s); if (o) o.outcome = "cancelled"; }); } catch { /* best effort */ }
        meta.error ??= `the worker exited while handover H${open.n} was still open: "${open.reason}"`;
      }
      if (!meta.error && r.code === 0) {
        const handovers = state ? state.handovers : [];
        const check = checkVerification(extractArtifact(r.text), ctx.criteria, evidence, handovers);
        if (check.ok) meta.artifact = check.rebuilt;
        else meta.error = redactSecrets(`verification document invalid: ${check.problems.join("; ")}`).text;
      }
      try { state = readVerifyState(id); } catch { /* keep the earlier read */ }
      const waited = waitedMs(state, meta.finished_at ?? new Date().toISOString());
      meta.waited_ms = waited;
      meta.duration_ms = Math.max(0, (meta.duration_ms ?? 0) - waited);
      if (meta.verify && state) meta.verify.handover_count = state.handovers.length;
      delete meta.waiting_reason;
      delete meta.waiting_since;
    },
  };

  const m = await startAgentDispatch({
    kind: "verify", session: hooks, task_id: a.task_id, platformId, branch: a.branch,
    workDir: workDir === a.project_root ? undefined : workDir, overrideBudget: a.override_budget,
    req: { projectRoot: a.project_root, extraReadRoots: [], model, prompt: "" },
  });
  return {
    dispatch_id: m.dispatch_id, platform: m.platform, branch: a.branch, status: m.status, worktree: m.worktree,
    evidence_dir: evidence, profile: label, handover_timeout_minutes: settings.handover_timeout_minutes,
  };
}
