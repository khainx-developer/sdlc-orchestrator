import { spawnSync } from "node:child_process";
import { resolveExe } from "../runtime/process.js";
import { PLATFORMS } from "./platforms.js";

export function isPlatformInstalled(id: string): boolean {
  const cmd = PLATFORMS[id]?.command;
  if (!cmd || id === "generic") return false;
  const exe = resolveExe(cmd);
  const r = spawnSync(exe, ["--version"], { timeout: 15_000, shell: process.platform === "win32" && /\.(cmd|bat)$/i.test(exe), stdio: "ignore" });
  return r.status === 0;
}
