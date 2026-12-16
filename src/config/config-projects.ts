import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { normRoot } from "../shared/paths.js";
import { readRawConfig, writeRawConfig, projectKey } from "./config-store.js";

export function addProject(root: string, opts: { requireExists?: boolean } = {}): { project_root: string; added: boolean } {
  const abs = resolve(root);
  if (opts.requireExists !== false && !existsSync(abs)) throw new Error(`not found: ${normRoot(abs)}`);
  const cfg = readRawConfig();
  cfg.projects = cfg.projects ?? {};
  const key = projectKey(cfg, root);
  const added = !cfg.projects[key];
  cfg.projects[key] ??= {};
  writeRawConfig(cfg);
  return { project_root: key, added };
}

export function removeProject(root: string): { project_root: string; removed: boolean } {
  const cfg = readRawConfig();
  const key = projectKey(cfg, root);
  const removed = !!cfg.projects?.[key];
  if (removed) { delete cfg.projects[key]; writeRawConfig(cfg); }
  return { project_root: key, removed };
}
