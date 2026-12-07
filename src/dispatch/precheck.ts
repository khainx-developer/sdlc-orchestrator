import { exec, execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { projectConfig, type ScopeCheck } from "../config/config.js";
import { redactForRepo } from "../config/redact.js";
import { checkShapes, formatHits } from "./shape-check.js";
import { detectAuditCommand, detectStaticCommand, foundDespiteExitZero, cannotRun } from "./security.js";

const execFileP = promisify(execFile);

/** A configured command of "none" (or "off") turns that check off. */
const DISABLED = /^(none|off|false)$/i;
/** How long one check may run before it counts as failed. */
export const CHECK_TIMEOUT_MS = 5 * 60_000;
/** How much of a failing check's output goes into the report. */
const OUTPUT_TAIL = 3000;

function readJson(file: string): any {
  try { return JSON.parse(readFileSync(file, "utf8")); } catch { return null; }
}
function pyproject(root: string): string {
  try { return readFileSync(join(root, "pyproject.toml"), "utf8"); } catch { return ""; }
}
const has = (root: string, ...files: string[]) => files.some((f) => existsSync(join(root, f)));

/** The repo's lint command: `lint_command` in config.json, else detected (npm "lint" script, ruff, go vet). null when there is none. */
export function detectLintCommand(root: string): string | null {
  const cfg = projectConfig(root)?.lint_command?.trim();
  if (cfg) return DISABLED.test(cfg) ? null : cfg;
  const pkg = readJson(join(root, "package.json"));
  if (pkg?.scripts?.lint) return "npm run lint";
  if (has(root, "ruff.toml", ".ruff.toml") || /^\[tool\.ruff/m.test(pyproject(root))) return "ruff check .";
  if (has(root, "go.mod")) return "go vet ./...";
  return null;
}

/** The repo's typecheck command: `typecheck_command` in config.json, else detected (npm script, tsc, mypy, pyright, go build). null when there is none. */
export function detectTypecheckCommand(root: string): string | null {
  const cfg = projectConfig(root)?.typecheck_command?.trim();
  if (cfg) return DISABLED.test(cfg) ? null : cfg;
  const pkg = readJson(join(root, "package.json"));
  const script = ["typecheck", "type-check", "check-types", "tsc"].find((s) => pkg?.scripts?.[s]);
  if (script) return `npm run ${script}`;
  if (pkg && has(root, "tsconfig.json") && (pkg.devDependencies?.typescript || pkg.dependencies?.typescript)) return "npx --no-install tsc --noEmit";
  if (has(root, "mypy.ini", ".mypy.ini") || /^\[tool\.mypy\]/m.test(pyproject(root))) return "mypy .";
  if (has(root, "pyrightconfig.json")) return "pyright";
  if (has(root, "go.mod")) return "go build ./...";
  return null;
}

export interface CheckResult {
  name: "lint" | "typecheck" | "dependency_audit" | "static_analysis" | "shapes";
  command: string | null;
  status: "passed" | "failed" | "timeout" | "skipped";
  exit_code?: number | null;
  duration_ms?: number;
  /** the last part of the output; kept for failures only */
  output?: string;
  /** why a check was skipped */
  note?: string;
}

export interface Precheck {
  /** false when a check failed or timed out. Skipped checks do not fail the pre-review. */
  ok: boolean;
  checks: CheckResult[];
  /** Markdown for the human (and for the reviewer, when everything passed) */
  report: string;
}

function runCommand(command: string, cwd: string, timeoutMs: number): Promise<{ code: number | null; output: string; timedOut: boolean }> {
  return new Promise((resolve) => {
    exec(command, { cwd, timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, windowsHide: true }, (err: any, stdout, stderr) => {
      const timedOut = !!err?.killed && err?.signal != null;
      const code = err ? (typeof err.code === "number" ? err.code : null) : 0;
      resolve({ code, output: `${stdout}${stderr}`.trim(), timedOut });
    });
  });
}

async function currentBranch(dir: string): Promise<string | null> {
  try { return (await execFileP("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: dir })).stdout.trim() || null; } catch { return null; }
}

const SHAPES_COMMAND = "built-in forbidden-shape scan of the added lines (C# shapes, and NOSONAR or sonar-project.properties changes in any file)";

/** The built-in C# scan: runs on git refs, needs no command, and skips (with the reason) when no C# file changed. `warn` reports hits without failing. */
async function shapesCheck(dir: string, base: string, branch: string, mode: ScopeCheck): Promise<CheckResult> {
  const t0 = Date.now();
  try {
    const r = await checkShapes(dir, base, branch);
    if (!r.changed) return { name: "shapes", command: SHAPES_COMMAND, status: "skipped", note: "no files changed" };
    const duration_ms = Date.now() - t0;
    if (!r.hits.length) return { name: "shapes", command: SHAPES_COMMAND, status: "passed", exit_code: 0, duration_ms };
    const output = formatHits(r.hits);
    if (mode === "warn") return { name: "shapes", command: SHAPES_COMMAND, status: "passed", exit_code: 0, duration_ms, output, note: `${r.hits.length} warning(s), shape_check is warn` };
    return { name: "shapes", command: SHAPES_COMMAND, status: "failed", exit_code: 1, duration_ms, output };
  } catch (e) {
    return { name: "shapes", command: SHAPES_COMMAND, status: "skipped", note: `could not diff ${base}...${branch}: ${(e as Error).message.split("\n")[0]}` };
  }
}

export function formatPrecheck(checks: CheckResult[]): string {
  return checks.map((c) => {
    if (c.status === "skipped") return `- ${c.name}: skipped, ${c.note}`;
    const head = `- ${c.name}: ${c.status === "passed" ? `passed${c.note ? ` (${c.note})` : ""}` : c.status === "timeout" ? `TIMED OUT after ${Math.round(CHECK_TIMEOUT_MS / 1000)}s` : `FAILED (exit ${c.exit_code})`} · \`${c.command}\``;
    return c.output ? `${head}\n\n\`\`\`\n${c.output}\n\`\`\`` : head;
  }).join("\n");
}

/**
 * The deterministic pass before an AI review: the repo's lint and typecheck commands, run in the directory that holds the task
 * branch. A failure means the change is not ready to be reviewed, and no AI session is worth starting. A check is skipped (and
 * says why) when there is no command for it, or when the directory is not on the branch: running it there would judge the wrong code.
 * Commands may be overridden for tests.
 */
export async function runPrecheck(a: { projectRoot: string; workDir?: string; branch: string; lint?: string | null; typecheck?: string | null; audit?: string | null; staticAnalysis?: string | null; timeoutMs?: number; shapes?: { mode: ScopeCheck; base: string } }): Promise<Precheck> {
  const dir = a.workDir ?? a.projectRoot;
  const timeoutMs = a.timeoutMs ?? CHECK_TIMEOUT_MS;
  const plan: [CheckResult["name"], string | null][] = [
    ["lint", a.lint !== undefined ? a.lint : detectLintCommand(dir)],
    ["typecheck", a.typecheck !== undefined ? a.typecheck : detectTypecheckCommand(dir)],
    ["dependency_audit", a.audit !== undefined ? a.audit : detectAuditCommand(dir)],
    ["static_analysis", a.staticAnalysis !== undefined ? a.staticAnalysis : detectStaticCommand(dir)],
  ];
  const security = (n: CheckResult["name"]) => n === "dependency_audit" || n === "static_analysis";
  const on = plan.some(([, c]) => c) ? await currentBranch(dir) : null;
  const wrongBranch = plan.some(([, c]) => c) && on !== a.branch;
  const checks: CheckResult[] = [];
  for (const [name, command] of plan) {
    if (!command) { checks.push({ name, command, status: "skipped", note: `no ${name.replace("_", " ")} command found (set ${name === "dependency_audit" ? "dependency_audit_command" : name === "static_analysis" ? "static_analysis_command" : `${name}_command`} in config.json to add one)` }); continue; }
    if (wrongBranch) { checks.push({ name, command, status: "skipped", note: `${dir} is on ${on ? `'${on}'` : "no branch"}, not '${a.branch}', so the check would judge other code` }); continue; }
    const t0 = Date.now();
    const r = await runCommand(command, dir, timeoutMs);
    const duration_ms = Date.now() - t0;
    const tail = r.output.slice(-OUTPUT_TAIL);
    const safe = redactForRepo(a.projectRoot, tail)?.text ?? tail; // a tool's output can quote a token it found: never pass it on raw
    if (r.code === 0 && !(security(name) && foundDespiteExitZero(command, r.output))) { checks.push({ name, command, status: "passed", exit_code: 0, duration_ms }); continue; }
    const why = security(name) && !r.timedOut && r.code !== 0 ? cannotRun(r.code, r.output) : null;
    if (why) { checks.push({ name, command, status: "skipped", note: `could not run: ${why}` }); continue; }
    checks.push({ name, command, status: r.timedOut ? "timeout" : "failed", exit_code: r.code, duration_ms, output: safe });
  }
  if (a.shapes && a.shapes.mode !== "off") checks.push(await shapesCheck(dir, a.shapes.base, a.branch, a.shapes.mode));
  return { ok: checks.every((c) => c.status !== "failed" && c.status !== "timeout"), checks, report: formatPrecheck(checks) };
}
