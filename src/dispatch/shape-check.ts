import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileP = promisify(execFile);

/** One forbidden shape found on an added line. */
export interface ShapeHit { file: string; line: number; message: string; text: string }

/** Escape hatch: a line carrying this comment is never reported. */
export const ALLOW_MARKER = "allow-forbidden:";

/**
 * Shapes that are wrong in any C# code base, checked on ADDED lines only so existing code never fails. This is the
 * deterministic backstop for the "never write this" lists in a repo's own skills: a model can skip a skill, it cannot skip this.
 * Kept to patterns with a near-zero false-positive rate; judgement calls (method length, naming) stay in the skills and the AI review.
 */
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

/**
 * Shapes wrong in any language: silencing Sonar instead of fixing what it found. Checked on ADDED lines of every file. A fix for PR
 * feedback is told not to do this; this check is the backstop, because the instructions are advice.
 */
export const ANY_FILE_RULES: [RegExp, string][] = [
  [/\bNOSONAR\b/, "NOSONAR silences Sonar instead of fixing the issue"],
];
const SONAR_CONFIG = /(^|\/)sonar-project\.properties$/;

/** Machine-generated or schema-snapshot files: not hand-written, so not judged. */
const GENERATED = /(\.Designer\.cs|\.g\.cs|[\\/]Migrations[\\/]|[\\/]Configurations[\\/])$/;

/** The forbidden shapes on the added lines of a unified diff (`git diff -U0` output). */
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

/** Scan the change on `branch` since it left `base`, straight from git refs (no checkout needed). */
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
