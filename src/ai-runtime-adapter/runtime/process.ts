import { execFile, execFileSync } from "node:child_process";
import { existsSync, statSync, readFileSync } from "node:fs";
import { delimiter, dirname, extname, isAbsolute, join } from "node:path";
import { attempt } from "../../shared/attempt.js";

export function resolveExe(cmd: string): string {
  if (process.platform !== "win32" || extname(cmd)) return cmd;
  let hits: string[] = [];
  try { hits = execFileSync("where", [cmd], { encoding: "utf8" }).split(/\r?\n/).map((l) => l.trim()).filter(Boolean); } catch { return cmd; }
  if (cmd === "copilot") {
    const arch = process.arch === "arm64" ? "arm64" : "x64";
    for (const h of hits.filter((l) => /\.cmd$/i.test(l))) {
      const native = join(dirname(h), "node_modules", "@github", "copilot", "node_modules", "@github", `copilot-win32-${arch}`, "copilot.exe");
      if (existsSync(native)) return native;
    }
  }
  return pickExe(hits, cmd);
}

export function pickExe(hits: string[], cmd: string): string {
  const real = hits.filter((l) => !/copilot-shim/i.test(l));
  return real.find((l) => /\.exe$/i.test(l)) ?? real.find((l) => /\.(cmd|bat)$/i.test(l)) ?? real[0] ?? hits[0] ?? cmd;
}

export function killTree(pid?: number) {
  if (!pid) return;
  attempt(() => {
    if (process.platform === "win32") execFileSync("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore" });
    else process.kill(pid, "SIGKILL");
  });
}

function startTimeCommand(pid: number): { cmd: string; args: string[] } | null {
  if (process.platform === "win32") return { cmd: "powershell.exe", args: ["-NoProfile", "-NonInteractive", "-Command", `(Get-Process -Id ${pid} -ErrorAction Stop).StartTime.ToUniversalTime().ToString('o')`] };
  if (process.platform === "darwin") return { cmd: "ps", args: ["-o", "lstart=", "-p", String(pid)] };
  return null;
}

function linuxStartTime(pid: number): string | null {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19] ?? null; // field 22 (starttime in ticks); the name in field 2 may hold spaces
  } catch { return null; }
}

export function processStartTime(pid: number): string | null {
  if (process.platform === "linux") return linuxStartTime(pid);
  const c = startTimeCommand(pid);
  if (!c) return null;
  try { return execFileSync(c.cmd, c.args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], windowsHide: true, timeout: 10_000 }).trim() || null; } catch { return null; }
}

export function processStartTimeAsync(pid: number): Promise<string | null> {
  if (process.platform === "linux") return Promise.resolve(linuxStartTime(pid));
  const c = startTimeCommand(pid);
  if (!c) return Promise.resolve(null);
  return new Promise((resolve) => execFile(c.cmd, c.args, { encoding: "utf8", windowsHide: true, timeout: 10_000 }, (err, out) => resolve(err ? null : out.trim() || null)));
}

export function checkProcess(pid: number, startedAt?: string): "alive" | "dead" | "reused" {
  try { process.kill(pid, 0); } catch (e: any) { if (e?.code !== "EPERM") return "dead"; } // EPERM: it exists but belongs to someone else
  if (!startedAt) return "alive";
  const now = processStartTime(pid);
  return now === null || now === startedAt ? "alive" : "reused";
}

const isFile = (p: string) => { try { return statSync(p).isFile(); } catch { return false; } };

export function findCommand(cmd: string): string | null {
  if (!cmd) return null;
  const exts = process.platform === "win32" && !extname(cmd) ? ["", ...(process.env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";").filter(Boolean)] : [""];
  const dirs = isAbsolute(cmd) || /[\\/]/.test(cmd) ? [""] : (process.env.PATH ?? "").split(delimiter).filter(Boolean);
  for (const d of dirs) for (const e of exts) { const p = d ? join(d, cmd + e) : cmd + e; if (isFile(p)) return p; }
  return null;
}
