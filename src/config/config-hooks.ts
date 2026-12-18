import { HOOK_EVENTS, SESSION_HOOK_EVENTS, type HookDef, type HookEvent } from "./config.js";
import { readRawConfig, writeRawConfig, projectKey } from "./config-store.js";

function hookList(cfg: any, root?: string): HookDef[] {
  return (root ? cfg.projects?.[projectKey(cfg, root)]?.hooks : cfg.hooks) ?? [];
}

export function listHooks(root?: string): { scope: string; hooks: HookDef[] }[] {
  const cfg = readRawConfig();
  if (root) return [{ scope: projectKey(cfg, root), hooks: hookList(cfg, root) }];
  return [{ scope: "global", hooks: hookList(cfg) }, ...Object.entries<any>(cfg.projects ?? {}).map(([k, v]) => ({ scope: k, hooks: (v?.hooks ?? []) as HookDef[] }))].filter((g) => g.hooks.length || g.scope === "global");
}

export function addHook(root: string | undefined, h: { name: string; event: string; command: string; stages?: string[]; tools?: string[]; timeout_seconds?: number }): { scope: string; hook: HookDef } {
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(h.name ?? "")) throw new Error("hook name: 1-40 letters, digits, - or _");
  if (!(HOOK_EVENTS as readonly string[]).includes(h.event)) throw new Error(`event '${h.event}' unknown. Events: ${HOOK_EVENTS.join(", ")}`);
  const session = (SESSION_HOOK_EVENTS as readonly string[]).includes(h.event);
  if (session && h.stages?.length) throw new Error("--stage applies to workflow events; a session hook takes --tool");
  if (!session && h.tools?.length) throw new Error("--tool applies only to session_pre_tool and session_post_tool");
  if (h.event === "session_stop" && h.tools?.length) throw new Error("session_stop has no tool to match");
  if (typeof h.command !== "string" || !h.command.trim()) throw new Error("hook command: expected non-empty text");
  if (h.timeout_seconds !== undefined && (!Number.isFinite(h.timeout_seconds) || h.timeout_seconds < 1 || h.timeout_seconds > 600)) throw new Error("timeout_seconds: expected 1 to 600");
  const cfg = readRawConfig();
  let holder: any = cfg;
  if (root) {
    const pk = projectKey(cfg, root);
    if (!cfg.projects?.[pk]) throw new Error(`${pk} is not registered; add it first: sdlc-orchestrator repos add <path>`);
    holder = cfg.projects[pk];
  }
  holder.hooks ??= [];
  if (holder.hooks.some((x: HookDef) => x.name === h.name)) throw new Error(`a hook named '${h.name}' already exists here; remove it first`);
  const hook: HookDef = { name: h.name, event: h.event as HookEvent, command: h.command.trim(), ...(h.stages?.length ? { stages: h.stages } : {}), ...(h.tools?.length ? { tools: h.tools } : {}), ...(h.timeout_seconds !== undefined ? { timeout_seconds: h.timeout_seconds } : {}) };
  holder.hooks.push(hook);
  writeRawConfig(cfg);
  return { scope: root ? projectKey(cfg, root) : "global", hook };
}

export function removeHook(root: string | undefined, name: string): { scope: string; removed: boolean } {
  const cfg = readRawConfig();
  const holder: any = root ? cfg.projects?.[projectKey(cfg, root)] : cfg;
  const before: HookDef[] = holder?.hooks ?? [];
  const removed = before.some((x) => x.name === name);
  if (removed) {
    holder.hooks = before.filter((x) => x.name !== name);
    if (!holder.hooks.length) delete holder.hooks;
    writeRawConfig(cfg);
  }
  return { scope: root ? projectKey(cfg, root) : "global", removed };
}
