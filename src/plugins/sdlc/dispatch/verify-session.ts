import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { normRoot } from "../../../shared/paths.js";
import { loadConfig, verifySettings, modelFor } from "../../../config/config.js";
import { memberPlan } from "./context.js";
import { redactSecrets } from "../../../config/redact.js";
import { dispatchDir, type DispatchMeta } from "../stores/dispatch-store.js";
import { ensureProfileDir, evidenceDir, expiredDeadline, openHandover, readVerifyState, updateVerifyState, type VerifyState } from "../stores/verify-state.js";
import { hashFiles, touchedSince } from "./guards.js";
import { processStartTimeAsync } from "../../../ai-factory-core/client.js";
import { startBackground } from "../../../ai-factory-core/client.js";
import { mcpClientPlatforms, resolvePlatform } from "../../../ai-factory-core/client.js";
import { bundledSkillsDir, extractArtifact, loadSkill, verifyPrompt } from "./prompt.js";
import { prepareWorkDir } from "./checkout.js";
import { changedFiles, git, startAgentDispatch, stopStartCommand, type SessionControl, type SessionHooks } from "./runner.js";
import { requireGitRepo } from "./target.js";
import { sleep, sha256 } from "./verify-handover.js";
import { checkVerification } from "../stores/verification-doc.js";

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
  const members = memberPlan(a, () => ({ platform: a.platform ?? cfg.default_platform, model: modelFor(a.project_root, a.model) }));
  const capable = members.filter((m) => resolvePlatform(m.platform, cfg.platforms ?? {}).platform.mcp_client);
  const member = capable[0] ?? members[0];
  const platformId = member.platform;
  const { platform } = resolvePlatform(platformId, cfg.platforms ?? {});
  if (!platform.mcp_client) throw new Error(`platform '${platformId}' cannot drive a browser through MCP${platform.noMcpReason ? `: ${platform.noMcpReason}` : ""}. Platforms that can: ${mcpClientPlatforms(cfg.platforms ?? {}).join(", ") || "none"}. Declare platforms.<id>.mcp_client in config.json for your own.`);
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
export type { Actor } from "./verify-handover.js";
export { HANDOVER_REPOLL_MS, requestHandover, awaitHandover, checkpoint, signalHandoverDone, pauseVerify, resumeVerify } from "./verify-handover.js";
export { clearProfile, runningVerifySessions } from "./verify-admin.js";
