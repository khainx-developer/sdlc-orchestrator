import { spawn, spawnSync } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { killTree } from "./process.js";
import { localRuntime } from "./local.js";
import type { ProcessSpec } from "./runtime.js";

export interface ShellSyncResult {
  code: number | null;
  output: string;
  error?: string;
  timedOut: boolean;
}

export function runShellSync(command: string, o: { cwd: string; env: NodeJS.ProcessEnv; input?: string; timeoutMs: number }): ShellSyncResult {
  const r = spawnSync(command, { cwd: o.cwd, shell: true, env: o.env, input: o.input, timeout: o.timeoutMs, windowsHide: true, encoding: "utf8", maxBuffer: 1024 * 1024 });
  const timedOut = (r.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT";
  return { code: r.status, output: `${r.stdout ?? ""}${r.stderr ?? ""}`, error: r.error?.message, timedOut };
}

export interface ProcessResult {
  code: number | null;
  output: string;
  error?: string;
  timedOut: boolean;
}

export function runProcess(spec: ProcessSpec, o: { timeoutMs: number; tail: number }): Promise<ProcessResult> {
  return new Promise((resolve) => {
    let out = "", timedOut = false, settled = false;
    let timer: NodeJS.Timeout | undefined;
    const end = (r: Omit<ProcessResult, "output" | "timedOut">) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve({ ...r, output: out, timedOut });
    };
    const keep = (d: Buffer | string) => { out = (out + d.toString()).slice(-o.tail); };
    let pid: number | undefined;
    try {
      pid = localRuntime.start(spec, { onStdout: keep, onStderr: keep, onExit: (code, error) => end({ code, error: error?.message }) }).pid;
    } catch (e: any) {
      end({ code: null, error: e.message });
      return;
    }
    if (!settled) timer = setTimeout(() => { timedOut = true; killTree(pid); }, o.timeoutMs);
  });
}

export function startBackground(o: { command: string; args: string[]; shell: boolean; cwd?: string; logFile: string; detached: boolean; unref: boolean }): { pid?: number } {
  const fd = openSync(o.logFile, "a");
  let child;
  try {
    child = spawn(o.command, o.args, { cwd: o.cwd, shell: o.shell, windowsHide: true, detached: o.detached, stdio: ["ignore", fd, fd] });
  } finally { closeSync(fd); }
  child.on("error", () => undefined);
  if (o.unref) child.unref();
  return { pid: child.pid };
}
