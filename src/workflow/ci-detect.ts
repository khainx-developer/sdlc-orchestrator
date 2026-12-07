/**
 * `sdlc-orchestrator ci detect`: find out which checks GitHub requires on a repo's base branch, so `ci_required_checks` need not be typed
 * by hand. Uses the user's own `gh` login. It only reads. The CI gate itself (ci-gate.ts) does not use this: it works from what the
 * agent reports for a PR, and falls back to the saved list only when GitHub marks no check as required.
 */
import { execFile } from "node:child_process";

export interface GhResult { ok: boolean; stdout: string; stderr: string; missing?: boolean }
export type GhRunner = (args: string[], cwd: string) => Promise<GhResult>;

/** Run the GitHub CLI. A missing `gh` is reported as such, never thrown. */
export const runGh: GhRunner = (args, cwd) =>
  new Promise((resolve) => {
    execFile("gh", args, { cwd, timeout: 30_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      if (err && (err as NodeJS.ErrnoException).code === "ENOENT") return resolve({ ok: false, stdout: "", stderr: "the GitHub CLI (gh) is not installed or not on PATH", missing: true });
      resolve({ ok: !err, stdout: String(stdout), stderr: String(stderr || (err as Error | null)?.message || "") });
    });
  });

const uniq = (xs: string[]) => [...new Set(xs.map((x) => x.trim()).filter(Boolean))];
const parse = (s: string): any => { try { return JSON.parse(s); } catch { return undefined; } };

/** `gh repo view --json nameWithOwner,defaultBranchRef` */
export function parseRepoView(stdout: string): { slug: string; defaultBranch: string } | null {
  const j = parse(stdout);
  return j?.nameWithOwner ? { slug: j.nameWithOwner, defaultBranch: j.defaultBranchRef?.name ?? "main" } : null;
}

/** Branch protection: `contexts` (older) and `checks[].context` (newer). */
export function parseProtection(stdout: string): string[] {
  const j = parse(stdout);
  return uniq([...(Array.isArray(j?.contexts) ? j.contexts : []), ...(Array.isArray(j?.checks) ? j.checks.map((c: any) => c?.context) : [])]);
}

/** Repository rulesets that apply to the branch: rules of type required_status_checks. */
export function parseRules(stdout: string): string[] {
  const j = parse(stdout);
  if (!Array.isArray(j)) return [];
  return uniq(j.filter((r: any) => r?.type === "required_status_checks").flatMap((r: any) => (r?.parameters?.required_status_checks ?? []).map((c: any) => c?.context)));
}

/** `gh pr checks <n> --json name,bucket,state,link` */
export function parsePrChecks(stdout: string): { name: string; bucket: string }[] {
  const j = parse(stdout);
  return Array.isArray(j) ? j.filter((c: any) => c?.name).map((c: any) => ({ name: String(c.name), bucket: String(c.bucket ?? c.state ?? "") })) : [];
}

export interface CiDetection {
  slug: string;
  branch: string;
  /** names GitHub requires on the branch (branch protection and rulesets together) */
  required: string[];
  /** what was read and what was not, in plain words */
  notes: string[];
  /** with a PR number: the checks that PR has, for picking by hand when nothing is required */
  pr_checks?: { name: string; bucket: string }[];
}

/** Read the required checks of `branch` (default: the repo's default branch) from GitHub. Throws a plain error when gh cannot be used at all. */
export async function detectCiChecks(repoDir: string, opts: { branch?: string; pr?: number; gh?: GhRunner } = {}): Promise<CiDetection> {
  const gh = opts.gh ?? runGh;
  const view = await gh(["repo", "view", "--json", "nameWithOwner,defaultBranchRef"], repoDir);
  if (!view.ok) throw new Error(view.missing ? `${view.stderr}. Install it from https://cli.github.com and run: gh auth login` : `gh could not read this repo (${view.stderr.trim().split("\n")[0]}). Is it a GitHub repo, and are you logged in (gh auth status)?`);
  const repo = parseRepoView(view.stdout);
  if (!repo) throw new Error("gh returned no repository name");
  const branch = opts.branch?.trim() || repo.defaultBranch;
  const notes: string[] = [];
  const fromProtection = await gh(["api", `repos/${repo.slug}/branches/${branch}/protection/required_status_checks`], repoDir);
  const protection = fromProtection.ok ? parseProtection(fromProtection.stdout) : [];
  if (!fromProtection.ok) notes.push(/404|not protected|not found/i.test(fromProtection.stderr) ? `branch protection: none on '${branch}'` : `branch protection: could not be read (${fromProtection.stderr.trim().split("\n")[0]}); reading it needs admin rights on the repo`);
  else notes.push(`branch protection: ${protection.length} required check(s)`);
  const fromRules = await gh(["api", `repos/${repo.slug}/rules/branches/${branch}`], repoDir);
  const rules = fromRules.ok ? parseRules(fromRules.stdout) : [];
  notes.push(fromRules.ok ? `rulesets: ${rules.length} required check(s)` : `rulesets: could not be read (${fromRules.stderr.trim().split("\n")[0]})`);
  const out: CiDetection = { slug: repo.slug, branch, required: uniq([...protection, ...rules]), notes };
  if (opts.pr) {
    const pr = await gh(["pr", "checks", String(opts.pr), "--json", "name,bucket,state,link"], repoDir);
    out.pr_checks = pr.ok ? parsePrChecks(pr.stdout) : [];
    if (!pr.ok) notes.push(`PR #${opts.pr}: its checks could not be read (${pr.stderr.trim().split("\n")[0]})`);
  }
  return out;
}
