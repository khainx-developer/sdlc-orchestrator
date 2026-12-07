import { execFile, execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, extname, join } from "node:path";

/**
 * Windows: pick something we can spawn reliably. VS Code puts a "copilot-shim" on PATH that refuses
 * multi-line arguments and cannot launch npm's copilot.cmd ("UnsupportedWindowsCommandValue"),
 * so for copilot we go straight to the native binary the npm package ships.
 */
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
  const real = hits.filter((l) => !/copilot-shim/i.test(l));
  return real.find((l) => /\.exe$/i.test(l)) ?? real[0] ?? hits[0] ?? cmd;
}

/** Kill the CLI and everything it spawned. child.kill() alone leaves grandchildren running on Windows (cmd shims, node wrappers). */
export function killTree(pid?: number) {
  if (!pid) return;
  try {
    if (process.platform === "win32") execFileSync("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore" });
    else process.kill(pid, "SIGKILL");
  } catch { /* already gone */ }
}

/**
 * A stable fingerprint of when a process started, or null where it cannot be read. The operating system reuses a pid after the
 * process ends, so a bare pid cannot say whether "the dispatch's process" is still the one we started; pid plus start time can.
 * Linux reads /proc, macOS asks `ps`, Windows asks PowerShell (about a third of a second, which is why the dispatch runner reads it
 * in the background). Only ever compared with a value produced by this same function on this machine.
 */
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

/**
 * Is `pid` still the process we started (`startedAt` from processStartTime)? "dead": no such process. "reused": a process has that
 * pid but started at a different time, so it is a stranger. "alive": the same process, or one that cannot be told apart because no
 * start time was recorded or readable (then a live pid is trusted, as it was before start times were recorded).
 */
export function checkProcess(pid: number, startedAt?: string): "alive" | "dead" | "reused" {
  try { process.kill(pid, 0); } catch (e: any) { if (e?.code !== "EPERM") return "dead"; } // EPERM: it exists but belongs to someone else
  if (!startedAt) return "alive";
  const now = processStartTime(pid);
  return now === null || now === startedAt ? "alive" : "reused";
}
