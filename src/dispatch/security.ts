/**
 * Security checks before the AI review (docs/lifecycle-design.md, stage G). We run the repo's own tools: a dependency audit and a static
 * analysis command. We build no scanner and keep no vulnerability database. This file only decides which command to run, whether a
 * failure means "found something" or "could not run", and which dependencies a branch adds. The caller (precheck.ts) runs them.
 */
import { execFile } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { projectConfig } from "../config/config.js";

const execFileP = promisify(execFile);
const DISABLED = /^(none|off|false)$/i;
const has = (root: string, ...files: string[]) => files.some((f) => existsSync(join(root, f)));
const hasExt = (root: string, re: RegExp) => { try { return readdirSync(root).some((f) => re.test(f)); } catch { return false; } };

/** The repo's dependency audit: `dependency_audit_command` in config.json ("none" turns it off), else detected from the lock file. null when there is none. */
export function detectAuditCommand(root: string): string | null {
  const cfg = projectConfig(root)?.dependency_audit_command?.trim();
  if (cfg) return DISABLED.test(cfg) ? null : cfg;
  if (has(root, "package-lock.json", "npm-shrinkwrap.json")) return "npm audit --audit-level=high";
  if (has(root, "pnpm-lock.yaml")) return "pnpm audit --audit-level high";
  if (has(root, "requirements.txt")) return "pip-audit -r requirements.txt";
  if (hasExt(root, /\.(sln|slnx|csproj)$/i)) return "dotnet list package --vulnerable --include-transitive";
  if (has(root, "go.mod")) return "govulncheck ./...";
  return null;
}

/** The repo's static analysis command: only `static_analysis_command` in config.json (for example `semgrep --config auto --error`, `bandit -r .`). No tool is assumed. */
export function detectStaticCommand(root: string): string | null {
  const cfg = projectConfig(root)?.static_analysis_command?.trim();
  return cfg && !DISABLED.test(cfg) ? cfg : null;
}

/** `dotnet list package --vulnerable` exits 0 even when it finds something: its output is the verdict. */
const REPORTS_IN_OUTPUT = /dotnet\s+list\s+package\b.*--vulnerable/i;
const FOUND_IN_OUTPUT = /has the following vulnerable packages/i;

/** Whether a command that exited 0 still found something. */
export function foundDespiteExitZero(command: string, output: string): boolean {
  return REPORTS_IN_OUTPUT.test(command) && FOUND_IN_OUTPUT.test(output);
}

/**
 * A non-zero exit is "found something" unless the tool could not run at all: not installed, or an audit that needs a network it does not
 * have. Those are skipped and say so, never reported as a finding and never as a pass.
 */
export function cannotRun(code: number | null, output: string): string | null {
  if (code === 127) return "the command is not installed here";
  if (/is not recognized as an internal or external command|: command not found|\bENOENT\b|No such file or directory/i.test(output)) return "the command is not installed here";
  if (/\b(ENOTFOUND|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN)\b|getaddrinfo|audit endpoint returned an error/i.test(output)) return "the audit could not reach its vulnerability service (no network?)";
  return null;
}

/** Manifest files whose added lines name a dependency. */
const MANIFESTS = ["package.json", "*/package.json", "*.csproj", "*/*.csproj", "Directory.Packages.props", "requirements*.txt", "pyproject.toml", "go.mod", "Pipfile"];
const VERSIONISH = /^([\^~<>=v]*\d[\w.\-+*|<>= ]*|\*|latest|(git\+|github:|file:|workspace:|npm:|https?:).*)$/;

/** The dependency named by one added manifest line, or null. */
export function dependencyOf(file: string, line: string): string | null {
  const l = line.replace(/^\+/, "").trim();
  if (!l || l.startsWith("#") || l.startsWith("//")) return null;
  const f = file.split("/").pop()!;
  if (f === "package.json") { const m = /^"([^"]+)"\s*:\s*"([^"]+)"/.exec(l); return m && VERSIONISH.test(m[2]) ? `${m[1]} ${m[2]}` : null; }
  if (/\.(csproj|props)$/.test(f)) { const m = /<PackageReference\s+(?:Include|Update)="([^"]+)"(?:[^>]*?\sVersion="([^"]+)")?/.exec(l) ?? /<PackageVersion\s+Include="([^"]+)"[^>]*?\sVersion="([^"]+)"/.exec(l); return m ? `${m[1]}${m[2] ? ` ${m[2]}` : ""}` : null; }
  if (/^requirements.*\.txt$/.test(f)) { if (/^-/.test(l)) return null; const m = /^([A-Za-z0-9_.\-]+)\s*([<>=!~]=?.*)?$/.exec(l); return m ? `${m[1]}${m[2] ? ` ${m[2].trim()}` : ""}` : null; }
  if (f === "pyproject.toml") { const m = /^"([A-Za-z0-9_.\-]+)\s*([<>=!~][^"]*)?",?$/.exec(l); return m ? `${m[1]}${m[2] ? ` ${m[2].trim()}` : ""}` : null; }
  if (f === "go.mod") { const m = /^(?:require\s+)?([\w.\-]+\.[\w.\-]+\/[\w.\-\/]+)\s+(v[\w.\-+]+)/.exec(l); return m ? `${m[1]} ${m[2]}` : null; }
  if (f === "Pipfile") { const m = /^([A-Za-z0-9_.\-]+)\s*=\s*"([^"]*)"/.exec(l); return m ? `${m[1]} ${m[2]}` : null; }
  return null;
}

/** The dependencies a branch adds or changes in manifest files, as `file: name version`, to be named for the reviewer. Capped; empty when none. */
export async function dependencyChanges(dir: string, base: string, branch: string, cap = 40): Promise<string[]> {
  let out: string;
  try { out = (await execFileP("git", ["diff", "-U0", "--no-color", `${base}...${branch}`, "--", ...MANIFESTS], { cwd: dir, maxBuffer: 16 * 1024 * 1024 })).stdout; }
  catch { return []; }
  const added: string[] = [], removed = new Set<string>();
  let file = "";
  for (const line of out.split(/\r?\n/)) {
    const h = /^\+\+\+ b\/(.+)$/.exec(line);
    if (h) { file = h[1]; continue; }
    if (/^--- /.test(line)) continue;
    if (!file || !(line.startsWith("+") || line.startsWith("-"))) continue;
    const dep = dependencyOf(file, line.slice(1));
    if (!dep) continue;
    if (line.startsWith("+")) added.push(`${file}: ${dep}`); else removed.add(`${file}: ${dep}`);
  }
  // a line that only moved (a comma added after it, a reorder) is the same dependency at the same version: not a change
  return [...new Set(added)].filter((d) => !removed.has(d)).slice(0, cap);
}

