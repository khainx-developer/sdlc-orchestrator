import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { BLOCKING_HOOK_EVENTS, SESSION_HOOK_EVENTS, loadConfig, projectConfig, type HookDef, type HookEvent } from "../../../config/config.js";
import { redactSecrets } from "../../../config/redact.js";
import { dataDir } from "../../../shared/paths.js";
import { runProcess, runShellSync } from "../../../ai-factory-core/client.js";
import type { SessionHookSpec } from "../../../ai-factory-core/client.js";
import { WorkflowError } from "../../../shared/errors.js";
import { attempt } from "../../../shared/attempt.js";

export class HookBlockedError extends WorkflowError {}

export interface HookContext {
  project_root: string;
  task_id?: string;
  stage?: string;
  from_stage?: string;
  to_stage?: string;
  reason?: string;
  needs_attention?: boolean;
  dispatch_id?: string;
  platform?: string;
  status?: string;
  exit_code?: number | null;
}

export interface HookResult { name: string; event: HookEvent; ok: boolean; exit_code: number | null; ms: number; output: string }

const DEFAULT_TIMEOUT_S = 30;
const MAX_OUTPUT = 500;
const logFile = () => join(dataDir(), "hooks-log.jsonl");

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

const cwdOf = (root: string) => (existsSync(root) ? root : process.cwd());
const timeoutMs = (h: HookDef) => Math.max(1, h.timeout_seconds ?? DEFAULT_TIMEOUT_S) * 1000;
const payload = (event: HookEvent, ctx: HookContext) => JSON.stringify({ event, ...ctx });

function finish(h: HookDef, event: HookEvent, ctx: HookContext, started: number, code: number | null, raw: string, startError?: string): HookResult {
  let output: string;
  try { output = redactSecrets((startError ?? raw).replace(/\[[0-9;]*[A-Za-z]/g, "").trim().slice(-MAX_OUTPUT), loadConfig().redact_extra ?? []).text; }
  catch { output = "[output withheld: redaction failed, check redact_extra in config.json]"; } // a bad pattern must not crash the server or leak the text
  const r: HookResult = { name: h.name, event, ok: code === 0 && !startError, exit_code: code, ms: Date.now() - started, output };
  attempt(() => appendFileSync(logFile(), JSON.stringify({ at: new Date().toISOString(), task_id: ctx.task_id ?? null, stage: ctx.stage ?? null, project_root: ctx.project_root, ...r }) + "\n"));
  return r;
}

export function checkHooks(event: HookEvent, ctx: HookContext): HookResult[] {
  if (!BLOCKING_HOOK_EVENTS.includes(event)) throw new Error(`${event} is not a blocking hook event`);
  const out: HookResult[] = [];
  for (const h of hooksFor(ctx.project_root, event, ctx.stage)) {
    const t = Date.now();
    const r = runShellSync(h.command, { cwd: cwdOf(ctx.project_root), env: envOf(event, h, ctx), input: payload(event, ctx), timeoutMs: timeoutMs(h) });
    const startError = r.error ? (r.timedOut ? `timed out after ${Math.round(timeoutMs(h) / 1000)} s` : `could not run: ${r.error}`) : undefined;
    const res = finish(h, event, ctx, t, r.code, r.output, startError);
    out.push(res);
    if (!res.ok) throw new HookBlockedError(`hook '${h.name}' (${event}) refused this step${res.exit_code !== null ? ` with exit code ${res.exit_code}` : ""}${res.output ? `: ${res.output}` : ""}. Fix the cause, or ask the user to change it with 'sdlc-orchestrator hooks'.`);
  }
  return out;
}

export function fireHooks(event: HookEvent, ctx: HookContext): Promise<HookResult[]> {
  let hooks: HookDef[];
  try { hooks = hooksFor(ctx.project_root, event, ctx.stage); } catch { return Promise.resolve([]); }
  return Promise.all(hooks.map(async (h) => {
    const t = Date.now();
    const r = await runProcess({ command: h.command, args: [], cwd: cwdOf(ctx.project_root), shell: true, env: envOf(event, h, ctx), stdin: payload(event, ctx) }, { timeoutMs: timeoutMs(h), tail: 4096 });
    if (r.timedOut) return finish(h, event, ctx, t, null, r.output, `timed out after ${Math.round(timeoutMs(h) / 1000)} s`);
    return finish(h, event, ctx, t, r.code, r.output, r.error ? `could not run: ${r.error}` : undefined);
  }));
}

export function hookLog(n = 20): unknown[] {
  if (!existsSync(logFile())) return [];
  return readFileSync(logFile(), "utf8").split("\n").filter(Boolean).slice(-n).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}

export function sessionHooksFor(root: string): SessionHookSpec[] {
  const all = [...(loadConfig().hooks ?? []), ...(projectConfig(root)?.hooks ?? [])];
  return all
    .filter((h) => (SESSION_HOOK_EVENTS as readonly string[]).includes(h.event) && h.command?.trim())
    .map((h) => ({ name: h.name, point: h.event.replace("session_", "") as SessionHookSpec["point"], command: h.command.trim(), ...(h.tools?.length ? { tools: h.tools } : {}), ...(h.timeout_seconds ? { timeout_seconds: h.timeout_seconds } : {}) }));
}
