import { runCommand } from "./execution/run-command.js";
import { localRuntime } from "../ai-runtime-adapter/runtime/local.js";

const TAIL = 8000;

export async function runE2eCommand(cwd: string, command: string, timeoutMs: number, redact: (text: string) => string): Promise<{ passed: boolean; exit_code: number | null; output: string }> {
  const r = await runCommand(localRuntime, { command, cwd, timeoutMs }).done;
  const out = r.timedOut ? `${r.output}\n[e2e command timed out after ${Math.round(timeoutMs / 60000)} min]` : r.output;
  const text = (r.error ? `${r.error}\n` : "") + out.replace(/\[[0-9;]*[A-Za-z]/g, "");
  return { passed: r.code === 0 && !r.error, exit_code: r.code, output: redact(text).slice(-TAIL) };
}
