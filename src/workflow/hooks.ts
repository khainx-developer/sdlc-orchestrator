import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { BLOCKING_HOOK_EVENTS, loadConfig, projectConfig, type HookDef, type HookEvent } from "../config/config.js";
import { redactSecrets } from "../config/redact.js";
import { dataDir } from "../shared/paths.js";
import { killTree } from "../dispatch/process.js";
import { WorkflowError } from "./errors.js";

/**
 * Hooks: commands the user configured (CLI only) that the server runs at workflow events. The server runs them, not the AI tool, so
 * they behave the same on Claude Code, Copilot and Cursor. `pre_transition` and `pre_dispatch` run first and can refuse the step
 * (fail closed: a non-zero exit, a timeout or a command that cannot start all refuse). The other events only observe: they run in
 * the background and never change the outcome. Output is redacted before it is logged or shown. The payload holds ids, stages and
 * statuses only, never ticket or document text.
 */
export class HookBlockedError extends WorkflowError {}

export interface HookContext {
  project_root: string;
  task_id?: string;
  /** the stage entered, approved or moved to; for dispatch events, the dispatch kind (analysis, coding, test-authoring, e2e) */
  stage?: string;
  from_stage?: string;
  to_stage?: string;
  reason?: string;
  needs_attention?: boolean;
  dispatch_id?: string;
  platform?: string;
  /** post_dispatch: completed | failed */
  status?: string;
  exit_code?: number | null;
}

export interface HookResult { name: string; event: HookEvent; ok: boolean; exit_code: number | null; ms: number; output: string }

const DEFAULT_TIMEOUT_S = 30;
const MAX_OUTPUT = 500;
const logFile = () => join(dataDir(), "hooks-log.jsonl");

/** Hooks listening to `event` for this repo and stage: the global ones first, then the repo's own. */
export function hooksFor(root: string, event: HookEvent, stage?: string): HookDef[] {
  const all = [...(loadConfig().hooks ?? []), ...(projectConfig(root)?.hooks ?? [])];
  return all.filter((h) => h.event === event && h.command?.trim() && (!h.stages?.length || (stage !== undefined && h.stages.includes(stage))));
}

function envOf(event: HookEvent, h: HookDef, ctx: HookContext): NodeJS.ProcessEnv {
  const e: NodeJS.ProcessEnv = { ...process.env, SDLC_EVENT: event, SDLC_HOOK_NAME: h.name, SDLC_PROJECT_ROOT: ctx.project_root };
  const set = (k: string, v: unknown) => { if (v !== undefined && v !== null) e[k] = String(v); };
  set("SDLC_TASK_ID", ctx.task_id); set("SDLC_STAGE", ctx.stage); set("SDLC_FROM_STAGE", ctx.from_stage); set("SDLC_TO_STAGE", ctx.to_stage);
  set("SDLC_DISPATCH_ID", ctx.dispatch_id); set("SDLC_PLATFORM", ctx.platform); set("SDLC_STATUS", ctx.status);
  return e;
}

const cwdOf = (root: string) => (existsSync(root) ? root : undefined);
const timeoutMs = (h: HookDef) => Math.max(1, h.timeout_seconds ?? DEFAULT_TIMEOUT_S) * 1000;
const payload = (event: HookEvent, ctx: HookContext) => JSON.stringify({ event, ...ctx });

function finish(h: HookDef, event: HookEvent, ctx: HookContext, started: number, code: number | null, raw: string, startError?: string): HookResult {
  let output: string;
  try { output = redactSecrets((startError ?? raw).replace(/\[[0-9;]*[A-Za-z]/g, "").trim().slice(-MAX_OUTPUT), loadConfig().redact_extra ?? []).text; }
  catch { output = "[output withheld: redaction failed, check redact_extra in config.json]"; } // a bad pattern must not crash the server or leak the text
  const r: HookResult = { name: h.name, event, ok: code === 0 && !startError, exit_code: code, ms: Date.now() - started, output };
  try { appendFileSync(logFile(), JSON.stringify({ at: new Date().toISOString(), task_id: ctx.task_id ?? null, stage: ctx.stage ?? null, project_root: ctx.project_root, ...r }) + "\n"); } catch { /* a log write must never break the workflow */ }
  return r;
}

/**
 * Run the blocking hooks of `event` one after the other and throw HookBlockedError at the first that fails. Call before the step
 * is carried out. Returns the results when all passed. `event` must be one of BLOCKING_HOOK_EVENTS.
 */
export function checkHooks(event: HookEvent, ctx: HookContext): HookResult[] {
  if (!BLOCKING_HOOK_EVENTS.includes(event)) throw new Error(`${event} is not a blocking hook event`);
  const out: HookResult[] = [];
  for (const h of hooksFor(ctx.project_root, event, ctx.stage)) {
    const t = Date.now();
    const r = spawnSync(h.command, { cwd: cwdOf(ctx.project_root), shell: true, env: envOf(event, h, ctx), input: payload(event, ctx), timeout: timeoutMs(h), windowsHide: true, encoding: "utf8", maxBuffer: 1024 * 1024 });
    const timedOut = (r.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT";
    const startError = r.error ? (timedOut ? `timed out after ${Math.round(timeoutMs(h) / 1000)} s` : `could not run: ${r.error.message}`) : undefined;
    const res = finish(h, event, ctx, t, r.status, `${r.stdout ?? ""}${r.stderr ?? ""}`, startError);
    out.push(res);
    if (!res.ok) throw new HookBlockedError(`hook '${h.name}' (${event}) refused this step${res.exit_code !== null ? ` with exit code ${res.exit_code}` : ""}${res.output ? `: ${res.output}` : ""}. Fix the cause, or ask the user to change it with 'sdlc-orchestrator hooks'.`);
  }
  return out;
}

/**
 * Run the observing hooks of `event` in the background. Never throws and never changes what happened; a failure is only logged.
 * Callers do not wait for the returned promise (tests do).
 */
export function fireHooks(event: HookEvent, ctx: HookContext): Promise<HookResult[]> {
  let hooks: HookDef[];
  try { hooks = hooksFor(ctx.project_root, event, ctx.stage); } catch { return Promise.resolve([]); }
  return Promise.all(hooks.map((h) => new Promise<HookResult>((resolve) => {
    const t = Date.now();
    let buf = "", done = false;
    const end = (code: number | null, err?: string) => { if (!done) { done = true; clearTimeout(timer); resolve(finish(h, event, ctx, t, code, buf, err)); } };
    let child;
    try { child = spawn(h.command, { cwd: cwdOf(ctx.project_root), shell: true, env: envOf(event, h, ctx), windowsHide: true, stdio: ["pipe", "pipe", "pipe"] }); }
    catch (e: any) { return resolve(finish(h, event, ctx, t, null, "", `could not run: ${e.message}`)); }
    const timer = setTimeout(() => { killTree(child.pid); end(null, `timed out after ${Math.round(timeoutMs(h) / 1000)} s`); }, timeoutMs(h));
    const keep = (d: Buffer) => { buf = (buf + d).slice(-4096); };
    child.stdout.on("data", keep); child.stderr.on("data", keep);
    child.stdin.on("error", () => { /* the hook did not read its input */ });
    child.stdin.end(payload(event, ctx));
    child.on("error", (e) => end(null, `could not run: ${e.message}`));
    child.on("close", (code) => end(code));
  })));
}

/** The last `n` hook runs, newest last. */
export function hookLog(n = 20): unknown[] {
  if (!existsSync(logFile())) return [];
  return readFileSync(logFile(), "utf8").split("\n").filter(Boolean).slice(-n).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}
