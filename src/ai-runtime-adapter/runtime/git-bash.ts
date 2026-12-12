import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { win32 } from "node:path";

export interface BashProbe {
  where(cmd: string): string[];
  exists(path: string): boolean;
}

const realProbe: BashProbe = {
  where: (cmd) => {
    try { return execFileSync("where", [cmd], { encoding: "utf8", windowsHide: true }).split(/\r?\n/).map((l) => l.trim()).filter(Boolean); } catch { return []; }
  },
  exists: existsSync,
};

const isLauncherStub = (p: string) => /\\WindowsApps\\/i.test(p);

function candidates(env: NodeJS.ProcessEnv, probe: BashProbe): string[] {
  const out: string[] = [];
  if (env.CLAUDE_CODE_GIT_BASH_PATH) out.push(env.CLAUDE_CODE_GIT_BASH_PATH);
  for (const g of probe.where("git")) {
    const root = win32.dirname(win32.dirname(g));
    out.push(win32.join(root, "bin", "bash.exe"), win32.join(root, "usr", "bin", "bash.exe"));
  }
  for (const base of [env.ProgramFiles, env["ProgramFiles(x86)"], env.LOCALAPPDATA && win32.join(env.LOCALAPPDATA, "Programs")]) {
    if (base) out.push(win32.join(base, "Git", "bin", "bash.exe"));
  }
  return out;
}

export function withGitBashOnPath(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform, probe: BashProbe = realProbe): NodeJS.ProcessEnv {
  if (platform !== "win32") return env;
  const first = probe.where("bash")[0];
  if (first && !isLauncherStub(first)) return env;
  const found = candidates(env, probe).find((c) => probe.exists(c));
  if (!found) return env;
  const key = Object.keys(env).find((k) => k.toLowerCase() === "path") ?? "Path";
  const dir = win32.dirname(found);
  return { ...env, [key]: env[key] ? `${dir};${env[key]}` : dir };
}
