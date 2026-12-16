import { readRawConfig, writeRawConfig, projectKey } from "./config-store.js";
import { coerce, PROJECT_SETTINGS, GLOBAL_ONLY_SETTINGS, CONTAINER_SETTINGS, AUTOPILOT_SETTINGS } from "./config-settings.js";

export function updateSetting(root: string | undefined, key: string, value: unknown): { scope: string; key: string; value: unknown; unset: boolean } {
  const cfg = readRawConfig();
  const unset = value === null || value === undefined;
  const ct = /^container\.(.+)$/.exec(key);
  if (ct) {
    const spec = CONTAINER_SETTINGS[ct[1]];
    if (!spec) throw new Error(`'${key}' is not a setting. Settable: ${Object.keys(CONTAINER_SETTINGS).map((k) => `container.${k}`).join(", ")}`);
    if (root) throw new Error("container.* settings are global; omit --repo");
    cfg.container = cfg.container ?? {};
    if (unset) delete cfg.container[ct[1]];
    else {
      const v = coerce(key, spec, value, cfg);
      if (ct[1] === "env" && (v as string[]).some((n) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(n))) throw new Error(`${key}: expected variable names`);
      cfg.container[ct[1]] = v;
    }
    if (!Object.keys(cfg.container).length) delete cfg.container;
    writeRawConfig(cfg);
    return { scope: "global", key, value: cfg.container?.[ct[1]] ?? null, unset };
  }
  const rt = /^platforms\.([A-Za-z0-9_-]+)\.runtime$/.exec(key);
  if (rt) {
    if (root) throw new Error("platforms.<id>.runtime is global; omit --repo");
    if (!unset && value !== "local" && value !== "container") throw new Error(`${key}: expected local or container`);
    cfg.platforms = cfg.platforms ?? {};
    if (unset) { if (cfg.platforms[rt[1]]) delete cfg.platforms[rt[1]].runtime; }
    else cfg.platforms[rt[1]] = { ...(cfg.platforms[rt[1]] ?? {}), runtime: value };
    writeRawConfig(cfg);
    return { scope: "global", key, value: cfg.platforms[rt[1]]?.runtime ?? null, unset };
  }
  const pm = /^platforms\.([A-Za-z0-9_-]+)\.(model|max_concurrent)$/.exec(key);
  if (pm) {
    const field = pm[2] as "model" | "max_concurrent";
    if (root) throw new Error(`platforms.<id>.${field} is global; ${field === "model" ? "for one repo set 'model' on the repo" : "it cannot be set per repo"}`);
    cfg.platforms = cfg.platforms ?? {};
    if (unset) { if (cfg.platforms[pm[1]]) delete cfg.platforms[pm[1]][field]; }
    else cfg.platforms[pm[1]] = { ...(cfg.platforms[pm[1]] ?? {}), [field]: coerce(key, { kind: field === "model" ? "string" : "positive_number", help: "" }, value, cfg) };
    writeRawConfig(cfg);
    return { scope: "global", key, value: cfg.platforms[pm[1]]?.[field] ?? null, unset };
  }
  const ap = /^autopilot\.(.+)$/.exec(key);
  if (ap) {
    const spec = AUTOPILOT_SETTINGS[ap[1]];
    if (!spec) throw new Error(`'${key}' is not a setting. Settable: ${Object.keys(AUTOPILOT_SETTINGS).map((k) => `autopilot.${k}`).join(", ")}`);
    if (root) throw new Error("autopilot.* settings are global; omit --repo");
    cfg.autopilot = cfg.autopilot ?? {};
    if (unset) delete cfg.autopilot[ap[1]];
    else {
      const v = coerce(key, spec, value, cfg);
      if (ap[1] === "platform" && v !== "copilot" && v !== "claude") throw new Error(`${key}: expected copilot or claude (for another CLI set autopilot.command)`);
      cfg.autopilot[ap[1]] = v;
    }
    if (!Object.keys(cfg.autopilot).length) delete cfg.autopilot;
    writeRawConfig(cfg);
    return { scope: "global", key, value: cfg.autopilot?.[ap[1]] ?? null, unset };
  }
  if (root) {
    const spec = PROJECT_SETTINGS[key];
    if (!spec) throw new Error(`'${key}' cannot be set per repo. Settable: ${Object.keys(PROJECT_SETTINGS).join(", ")}`);
    const pk = projectKey(cfg, root);
    if (!cfg.projects?.[pk]) throw new Error(`${pk} is not registered; add it first: sdlc-orchestrator repos add <path>`);
    if (unset) delete cfg.projects[pk][key];
    else cfg.projects[pk][key] = coerce(key, spec, value, cfg);
    writeRawConfig(cfg);
    return { scope: pk, key, value: cfg.projects[pk][key] ?? null, unset };
  }
  const spec = GLOBAL_ONLY_SETTINGS[key] ?? (PROJECT_SETTINGS[key]?.global ? PROJECT_SETTINGS[key] : undefined);
  if (!spec) {
    const ok = [...Object.keys(GLOBAL_ONLY_SETTINGS), ...Object.entries(PROJECT_SETTINGS).filter(([, v]) => v.global).map(([k]) => k), "platforms.<id>.model", "platforms.<id>.max_concurrent"];
    throw new Error(`'${key}' cannot be set globally. Settable: ${ok.join(", ")}`);
  }
  if (key === "default_platform" && unset) throw new Error("default_platform cannot be unset");
  if (unset) delete cfg[key]; else cfg[key] = coerce(key, spec, value, cfg);
  writeRawConfig(cfg);
  return { scope: "global", key, value: cfg[key] ?? null, unset };
}
