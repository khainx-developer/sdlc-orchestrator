import { readRawConfig, projectKey } from "./config-store.js";
import { withMaskedMcp } from "./project-mcp.js";
import { PROJECT_SETTINGS, GLOBAL_ONLY_SETTINGS, CONTAINER_SETTINGS, AUTOPILOT_SETTINGS } from "./config-settings.js";

export function describeConfig(root?: string) {
  const cfg = readRawConfig();
  const global: Record<string, unknown> = {};
  const globalKeys = [...Object.keys(GLOBAL_ONLY_SETTINGS), ...Object.entries(PROJECT_SETTINGS).filter(([, v]) => v.global).map(([k]) => k)];
  for (const k of globalKeys) if (cfg[k] !== undefined) global[k] = cfg[k];
  const platforms = Object.fromEntries(Object.entries<any>(cfg.platforms ?? {}).map(([id, p]) => [id, { model: p?.model ?? null, command: p?.command ?? null, runtime: p?.runtime ?? "local" }]));
  const want = root ? projectKey(cfg, root) : undefined;
  const projects = Object.fromEntries(Object.entries<any>(cfg.projects ?? {}).filter(([k]) => !want || k === want).map(([k, v]) => [k, withMaskedMcp(v)]));
  if (cfg.autopilot) global.autopilot = cfg.autopilot;
  if (cfg.container) global.container = cfg.container;
  if (cfg.model_groups && Object.keys(cfg.model_groups).length) global.model_groups = cfg.model_groups;
  if (cfg.hooks?.length) global.hooks = cfg.hooks;
  if (cfg.features && Object.keys(cfg.features).length) global.features = cfg.features;
  return { global, platforms, projects, autopilot_settings: Object.fromEntries(Object.entries(AUTOPILOT_SETTINGS).map(([k, v]) => [`autopilot.${k}`, v.help])), container_settings: Object.fromEntries(Object.entries(CONTAINER_SETTINGS).map(([k, v]) => [`container.${k}`, v.help])), project_settings: { ...Object.fromEntries(Object.entries(PROJECT_SETTINGS).map(([k, v]) => [k, v.help])) } };
}
