import { execute } from "./execute.js";
import type { Runtime } from "../../ai-runtime-adapter/runtime/runtime.js";

export interface CommandSpec {
  command: string;
  cwd: string;
  timeoutMs?: number;
  maxCapture?: number;
}

export interface CommandResult {
  code: number | null;
  error?: string;
  output: string;
  timedOut: boolean;
}

export interface RunningCommand {
  pid?: number;
  done: Promise<CommandResult>;
}

const DEFAULT_CAPTURE = 64 * 1024;

export function runCommand(runtime: Runtime, spec: CommandSpec): RunningCommand {
  let timedOut = false;
  let timer: NodeJS.Timeout | undefined;
  const run = execute(runtime, { command: spec.command, args: [], cwd: spec.cwd, shell: true }, { maxCapture: spec.maxCapture ?? DEFAULT_CAPTURE });
  if (spec.timeoutMs) timer = setTimeout(() => { timedOut = true; runtime.kill(run.pid); }, spec.timeoutMs);
  const done = run.done.then((o): CommandResult => {
    if (timer) clearTimeout(timer);
    return { code: o.code, error: o.spawnError?.message, output: o.combined, timedOut };
  });
  return { pid: run.pid, done };
}
