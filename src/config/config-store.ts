import { readFileSync, existsSync, mkdirSync, realpathSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { dataDir, normRoot } from "../shared/paths.js";
import { writeFileAtomic } from "../shared/fs-safe.js";

export const configFile = () => process.env.SDLC_CONFIG ?? join(dataDir(), "config.json");

export function readRawConfig(): any {
  const f = configFile();
  return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : { default_platform: "claude", platforms: {} };
}
export function writeRawConfig(cfg: any) {
  const f = configFile();
  mkdirSync(dirname(f), { recursive: true });
  writeFileAtomic(existsSync(f) ? realpathSync(f) : f, JSON.stringify(cfg, null, 2));
}

export function projectKey(cfg: any, root: string): string {
  const abs = normRoot(resolve(root));
  return Object.keys(cfg.projects ?? {}).find((k) => normRoot(k).toLowerCase() === abs.toLowerCase()) ?? abs;
}
