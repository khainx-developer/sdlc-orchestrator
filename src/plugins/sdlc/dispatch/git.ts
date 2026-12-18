import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { relative } from "node:path";
import { porcelainPath } from "./guards.js";
import { succeededAsync } from "../../../shared/attempt.js";

const execFileP = promisify(execFile);

export async function git(cwd: string, ...args: string[]) {
  const { stdout } = await execFileP("git", args, { cwd });
  return stdout.trim();
}
async function statusLines(cwd: string, ...extra: string[]): Promise<string[]> {
  try {
    const { stdout } = await execFileP("git", ["status", "--porcelain", ...extra], { cwd, maxBuffer: 64 * 1024 * 1024 });
    return stdout.split(String.fromCharCode(10)).map((l) => l.trimEnd()).filter(Boolean);
  } catch { return []; }
}

async function porcelain(cwd: string): Promise<string[]> {
  return (await statusLines(cwd, "--untracked-files=all")).map(porcelainPath);
}

export async function changedFiles(cwd: string): Promise<string[]> {
  return (await statusLines(cwd, "--untracked-files=all")).map(porcelainPath);
}

export async function porcelainAll(root: string, repos: string[]): Promise<string[]> {
  const perRepo = await Promise.all(repos.map(async (k) => {
    const prefix = relative(root, k).split("\\").join("/");
    return (await porcelain(k)).map((f) => (prefix ? `${prefix}/${f}` : f));
  }));
  return perRepo.flat();
}

export async function resolveBase(cwd: string, base: string): Promise<string> {
  for (const ref of [base, `origin/${base}`]) {
    if (await succeededAsync(() => git(cwd, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`))) return ref;
  }
  throw new Error(`base branch '${base}' does not exist in ${cwd} (neither locally nor as origin/${base}). Create or fetch it, or change the task's base with set_task_base.`);
}

export async function ensureBranch(cwd: string, branch: string, base?: string | null) {
  await git(cwd, "rev-parse", "--is-inside-work-tree");
  const current = await git(cwd, "rev-parse", "--abbrev-ref", "HEAD");
  if (current === branch) return;
  let exists = true;
  try { await git(cwd, "rev-parse", "--verify", `refs/heads/${branch}`); } catch { exists = false; }
  if (exists) await git(cwd, "checkout", branch);
  else if (base) await git(cwd, "checkout", "-b", branch, await resolveBase(cwd, base));
  else await git(cwd, "checkout", "-b", branch);
}
