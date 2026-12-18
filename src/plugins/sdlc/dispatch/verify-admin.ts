import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { dataDir, normRoot } from "../../../shared/paths.js";
import { isRunning, type DispatchMeta } from "../stores/dispatch-store.js";
import { profileDir } from "../stores/verify-state.js";
import { getDispatch } from "./runner.js";
import { attempt } from "../../../shared/attempt.js";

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

export function runningVerifySessions(): DispatchMeta[] {
  const dir = join(dataDir(), "dispatches");
  if (!existsSync(dir)) return [];
  const out: DispatchMeta[] = [];
  for (const id of readdirSync(dir)) {
    if (!/^d_[0-9a-f]{8}$/.test(id)) continue;
    attempt(() => {
      const m = getDispatch(id);
      if (m.kind === "verify" && isRunning(m.status)) out.push(m);
    });
  }
  return out;
}
