import { spawn } from "node:child_process";
import { killTree } from "./process.js";

const TAIL = 8000;

export function runE2eCommand(cwd: string, command: string, timeoutMs: number, redact: (text: string) => string): Promise<{ passed: boolean; exit_code: number | null; output: string }> {
  return new Promise((resolve) => {
    let out = "";
    const keep = (d: Buffer | string) => { out = (out + d).slice(-64 * 1024); };
    const child = spawn(command, { cwd, shell: true, windowsHide: true });
    const timer = setTimeout(() => { out += `\n[e2e command timed out after ${Math.round(timeoutMs / 60000)} min]`; killTree(child.pid); }, timeoutMs);
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    const done = (code: number | null, err?: Error) => {
      clearTimeout(timer);
      const text = (err ? `${err.message}\n` : "") + out.replace(/\[[0-9;]*[A-Za-z]/g, "");
      resolve({ passed: code === 0 && !err, exit_code: code, output: redact(text).slice(-TAIL) });
    };
    child.on("error", (e) => done(null, e));
    child.on("close", (c) => done(c));
  });
}
