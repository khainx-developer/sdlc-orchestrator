import { spawn } from "node:child_process";
import { killTree, checkProcess, processStartTimeAsync } from "../process.js";
import type { ProcessHandlers, ProcessSpec, Runtime, RuntimeProcess } from "./runtime.js";

export class LocalRuntime implements Runtime {
  start(spec: ProcessSpec, h: ProcessHandlers): RuntimeProcess {
    const child = spawn(spec.command, spec.args, { cwd: spec.cwd, shell: spec.shell, windowsHide: true, stdio: ["pipe", "pipe", "pipe"], ...(spec.env ? { env: spec.env } : {}) });
    child.stdout.on("data", h.onStdout);
    child.stderr.on("data", h.onStderr);
    child.stdin.on("error", () => undefined);
    if (spec.stdin !== undefined) child.stdin.end(spec.stdin); else child.stdin.end();
    child.on("error", (e) => h.onExit(null, e));
    child.on("close", (code) => h.onExit(code));
    return { pid: child.pid };
  }
  kill(pid?: number): void { killTree(pid); }
  check(pid: number, startedAt?: string) { return checkProcess(pid, startedAt); }
  startedAt(pid: number) { return processStartTimeAsync(pid); }
}

export const localRuntime: Runtime = new LocalRuntime();
