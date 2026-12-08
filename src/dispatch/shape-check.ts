import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileP = promisify(execFile);

export interface ShapeHit { file: string; line: number; message: string; text: string }

export const ALLOW_MARKER = "allow-forbidden:";

export const RULES: [RegExp, string][] = [
  [/\bthrow\s+(ex|e|exc|exception|err)\s*;/, "`throw ex;` resets the stack trace: use `throw;`"],
  [/\basync\s+void\b/, "`async void`: return Task (event handlers only, with justification)"],
  [/\.GetAwaiter\(\)\s*\.GetResult\(\)/, "blocking on a Task (.GetAwaiter().GetResult()): await it"],
  [/\)\s*\.Wait\(\)|\bTask\.WaitAll\(|\bTask\.WaitAny\(/, "blocking on a Task (.Wait/WaitAll): await it"],
  [/\b(Task\.Run|\w*Async\w*)\([^;]*\)\s*\.Result\b/, "blocking on a Task (.Result): await it"],
  [/catch\s*(\([^)]*\))?\s*\{\s*\}/, "empty catch swallows the exception: log it or rethrow"],
  [/\bTODO\b(?!.*[A-Z]{2,}-\d+)/, "TODO without a ticket id (e.g. TODO PM-1234)"],
  [/\b(password|pwd|secret|apikey|api_key|connectionstring)\w*\s*=\s*"[^"{}]{4,}"/i, "possible hard-coded secret or connection string: use configuration"],
  [/"\s*(select|insert|update|delete)\s[^"]*"\s*\+/i, "string-built SQL: use parameters"],
  [/\.ExecuteSqlCommand\(\s*\$"/i, "interpolated SQL passed to ExecuteSqlCommand: use parameters"],
];

export const ANY_FILE_RULES: [RegExp, string][] = [
  [/\bNOSONAR\b/, "NOSONAR silences Sonar instead of fixing the issue"],
];
const SONAR_CONFIG = /(^|\/)sonar-project\.properties$/;

const GENERATED = /(\.Designer\.cs|\.g\.cs|[\\/]Migrations[\\/]|[\\/]Configurations[\\/])$/;

export function scanPatch(patch: string): ShapeHit[] {
  const hits = new Map<string, ShapeHit>();
  let file: string | null = null;
  let line = 0;
  for (const l of patch.split(/\r?\n/)) {
    let m: RegExpExecArray | null;
    if ((m = /^\+\+\+ b\/(.+)$/.exec(l))) { file = m[1]; continue; }
    if ((m = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(l))) { line = Number(m[1]); continue; }
    if (l.startsWith("+") && !l.startsWith("+++")) {
      const text = l.slice(1);
      if (file && SONAR_CONFIG.test(file) && !text.includes(ALLOW_MARKER)) hits.set(`${file}:${line}:sonar-config`, { file, line, message: "sonar-project.properties changed: a fix must not change what Sonar checks", text: text.trim() });
      if (file && !text.includes(ALLOW_MARKER)) for (const [re, message] of ANY_FILE_RULES) if (re.test(text)) hits.set(`${file}:${line}:${message}`, { file, line, message, text: text.trim() });
      if (file && /\.cs$/i.test(file) && !GENERATED.test(file) && !text.includes(ALLOW_MARKER)) {
        for (const [re, message] of RULES) if (re.test(text)) hits.set(`${file}:${line}:${message}`, { file, line, message, text: text.trim() });
      }
      line++;
    }
  }
  return [...hits.values()].sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}

export interface ShapeCheck { changed: boolean; hits: ShapeHit[] }

export async function checkShapes(dir: string, base: string, branch: string): Promise<ShapeCheck> {
  const { stdout } = await execFileP("git", ["diff", "-U0", "--no-color", `${base}...${branch}`], { cwd: dir, maxBuffer: 256 * 1024 * 1024 });
  return { changed: stdout.includes("+++ b/"), hits: scanPatch(stdout) };
}

export function formatHits(hits: ShapeHit[], max = 30): string {
  const shown = hits.slice(0, max).map((h) => `${h.file}:${h.line}: ${h.message}\n    ${h.text}`);
  if (hits.length > max) shown.push(`... and ${hits.length - max} more`);
  shown.push(`Fix them, or put \`// ${ALLOW_MARKER} <reason>\` on a line that is justified.`);
  return shown.join("\n");
}
