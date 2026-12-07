import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { loadConfig, projectConfig } from "../config/config.js";
import { latestDispatch } from "../stores/dispatch-store.js";

const execFileP = promisify(execFile);

/** How much of the diff goes into the prompt. Past this the rest is listed by name only, and the reviewer is told. */
export const MAX_DIFF_CHARS = 80_000;

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await execFileP("git", args, { cwd, maxBuffer: 256 * 1024 * 1024 });
  return stdout;
}

/** The branch the change is measured against: the explicit one, else main, else master. */
export async function detectBase(root: string, explicit?: string): Promise<string> {
  const candidates = explicit ? [explicit] : ["main", "master"];
  for (const c of candidates) {
    try { await git(root, "rev-parse", "--verify", "--quiet", c); return c; } catch { /* try the next */ }
  }
  throw new Error(explicit ? `base branch '${explicit}' not found in ${root}` : `no main or master branch in ${root}; pass base_branch`);
}

export interface BranchDiff {
  base: string;
  /** `git diff --stat` of the whole change */
  stat: string;
  /** the patch, cut at MAX_DIFF_CHARS */
  patch: string;
  truncated: boolean;
  files: string[];
  /** files whose patch was cut off or left out */
  omitted: string[];
}

/** The change on `branch` since it left `base` (three-dot diff, so changes made on base afterwards are not counted). */
export async function branchDiff(root: string, branch: string, base?: string): Promise<BranchDiff> {
  const b = await detectBase(root, base);
  const range = `${b}...${branch}`;
  const [stat, names, full] = await Promise.all([git(root, "diff", "--stat", range), git(root, "diff", "--name-only", range), git(root, "diff", "--no-color", range)]);
  const files = names.split(/\r?\n/).filter(Boolean);
  if (!files.length) throw new Error(`no changes between ${b} and ${branch}: nothing to review`);
  if (full.length <= MAX_DIFF_CHARS) return { base: b, stat: stat.trim(), patch: full, truncated: false, files, omitted: [] };
  // keep whole files while they fit, so the reviewer never sees half a hunk of a file it thinks is complete
  const parts = full.split(/^(?=diff --git )/m);
  let used = 0;
  const kept: string[] = [], omitted: string[] = [];
  for (const p of parts) {
    const name = /^diff --git a\/(.+?) b\//.exec(p)?.[1] ?? "(unknown)";
    if (used + p.length <= MAX_DIFF_CHARS) { kept.push(p); used += p.length; } else omitted.push(name);
  }
  return { base: b, stat: stat.trim(), patch: kept.join(""), truncated: true, files, omitted };
}

// ---------- acceptance criteria ----------

import { extractAcceptanceCriteria } from "../shared/criteria.js";
export { extractAcceptanceCriteria };

// ---------- callers and tests of the changed code ----------

export interface RelatedFiles {
  /** changed exported symbols the search used */
  symbols: string[];
  /** files outside the diff that mention a changed symbol, with the symbols they use (most symbols first) */
  callers: { file: string; uses: string[] }[];
  /** existing test files outside the diff: those that mention a changed symbol, or are named after a changed file */
  tests: { file: string; why: string }[];
}

const MAX_SYMBOLS = 25;
const MAX_CALLERS = 15;
const MAX_TESTS = 10;
/** Names too common to say anything when found elsewhere. */
const GENERIC = new Set(["default", "index", "main", "init", "run", "get", "set", "test", "data", "config", "handler"]);
const isTestFile = (f: string) => /(^|[\\/])(tests?|__tests__|spec)[\\/]|[._-](test|spec)\.[a-z]+$|(^|[\\/])test_[^\\/]+\.py$|_test\.go$/i.test(f);
const stem = (f: string) => (f.split(/[\\/]/).pop() ?? f).replace(/\.[^.]+$/, "").replace(/[._-](test|spec)$/i, "").replace(/^test_/, "").replace(/_test$/, "");

/** Exported symbol names declared on added or removed lines of a patch (TS/JS exports, public Python defs and classes, exported Go funcs and types). */
export function changedSymbols(patch: string): string[] {
  const names = new Set<string>();
  for (const line of patch.split(/\r?\n/)) {
    if (!/^[+-](?![+-])/.test(line)) continue;
    const l = line.slice(1);
    let m = /^\s*export\s+(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:function\*?|class|const|let|var|interface|type|enum)\s+([A-Za-z_$][\w$]*)/.exec(l);
    if (m) names.add(m[1]);
    m = /^\s*export\s*\{([^}]*)\}/.exec(l);
    if (m) for (const part of m[1].split(",")) { const n = part.trim().split(/\s+as\s+/i).pop()?.trim(); if (n && /^[A-Za-z_$][\w$]*$/.test(n)) names.add(n); }
    m = /^(?:async\s+)?(?:def|class)\s+([A-Za-z]\w*)/.exec(l); // top-level python, public only
    if (m) names.add(m[1]);
    m = /^func\s+(?:\([^)]*\)\s*)?([A-Z]\w*)/.exec(l) ?? /^type\s+([A-Z]\w*)/.exec(l);
    if (m) names.add(m[1]);
  }
  return [...names].filter((n) => n.length >= 4 && !GENERIC.has(n.toLowerCase())).slice(0, MAX_SYMBOLS);
}

/**
 * Callers and existing tests of what the change touches, read from the branch (not the working tree, which may be on another branch),
 * so the reviewer starts from the right files instead of guessing. Heuristic: a word match of exported names, not a call graph.
 */
export async function relatedFiles(root: string, branch: string, diff: BranchDiff): Promise<RelatedFiles> {
  const symbols = changedSymbols(diff.patch);
  const changed = new Set(diff.files);
  const hits = new Map<string, Set<string>>();
  await Promise.all(symbols.map(async (s) => {
    try {
      const out = await git(root, "grep", "-l", "-w", "-I", "-F", "-e", s, branch, "--");
      for (const raw of out.split(/\r?\n/).filter(Boolean)) {
        const file = raw.startsWith(`${branch}:`) ? raw.slice(branch.length + 1) : raw;
        if (changed.has(file)) continue;
        (hits.get(file) ?? hits.set(file, new Set()).get(file)!).add(s);
      }
    } catch { /* git grep exits 1 when nothing matches */ }
  }));
  const ranked = [...hits].map(([file, u]) => ({ file, uses: [...u].sort() })).sort((a, b) => b.uses.length - a.uses.length || a.file.localeCompare(b.file));
  const tests = new Map<string, string>();
  for (const r of ranked) if (isTestFile(r.file) && tests.size < MAX_TESTS) tests.set(r.file, `uses ${r.uses.join(", ")}`);
  // tests named after a changed file (src/mailer.ts -> test/mailer.test.ts), even when they mention no exported symbol
  const wanted = new Set(diff.files.filter((f) => !isTestFile(f)).map(stem).filter((s) => s.length >= 3));
  if (wanted.size) {
    try {
      const all = (await git(root, "ls-tree", "-r", "--name-only", branch)).split(/\r?\n/).filter(Boolean);
      for (const f of all) if (isTestFile(f) && !changed.has(f) && !tests.has(f) && tests.size < MAX_TESTS && wanted.has(stem(f))) tests.set(f, "named after a changed file");
    } catch { /* no listing: skip name matches */ }
  }
  return {
    symbols,
    callers: ranked.filter((r) => !isTestFile(r.file)).slice(0, MAX_CALLERS),
    tests: [...tests].map(([file, why]) => ({ file, why })),
  };
}

/** The TASK INPUT for the code-review skill. */
export function reviewInstructions(a: { context: string; branch: string; diff: BranchDiff; criteria?: string[]; related?: RelatedFiles; precheck?: string; dependencies?: string[]; testLevels?: string[] }): string {
  const d = a.diff;
  const criteria = a.criteria ?? extractAcceptanceCriteria(a.context);
  const checklist = criteria.length
    ? [
        `ACCEPTANCE CHECKLIST (${criteria.length}). Check off every item, in this order. Under "Plan compliance" write one line per item starting with its ID: met, not met or not verifiable, with the input you traced and what it returned. An item you did not check is not met. A criterion the change does not satisfy is a finding.`,
        ...criteria.map((c) => `- [ ] ${c}`),
      ]
    : ["ACCEPTANCE CHECKLIST: none could be found in the text above. Say so under \"Plan compliance\" and judge the change against the plan's steps and Test Plan instead."];
  const r = a.related;
  const relatedBlock = r && (r.callers.length || r.tests.length)
    ? [
        `RELATED FILES (not in the diff). Callers and tests of the exported names the change touches (${r.symbols.join(", ")}). Read them: check that callers still work with the new behaviour and that the existing tests still describe it. A word match, not a call graph: it may miss callers and include homonyms.`,
        ...(r.callers.length ? ["Callers:", ...r.callers.map((c) => `- ${c.file} (uses ${c.uses.join(", ")})`)] : []),
        ...(r.tests.length ? ["Existing tests:", ...r.tests.map((t) => `- ${t.file} (${t.why})`)] : []),
        "",
      ]
    : [];
  return [
    `Review the change on branch '${a.branch}' against '${d.base}'.`,
    "",
    "WHAT THE CHANGE WAS SUPPOSED TO DO (requirement and plan):",
    a.context.trim(),
    "",
    ...checklist,
    "",
    ...(a.precheck ? ["AUTOMATED CHECKS ALREADY RUN (do not re-run these):", a.precheck, ""] : []),
    ...(a.testLevels?.length ? ["TEST LEVELS BY CRITERION (read from the plan's Test Plan; the repo has test_levels on). Under \"Plan compliance\" say for each criterion whether the level that covers it is enough for its risk: a changed API contract or an integration needs an [api] test, pure logic is fine with [unit], a critical user journey may need [e2e], and e2e is never owed for every story. A criterion with no test or only a weaker level than its risk needs is a finding (for example: no API test covers AC2). Check that the tests the plan lists exist in the diff.", ...a.testLevels.map((l) => `- ${l}`), ""] : []),
    ...(a.dependencies?.length ? [`NEW OR CHANGED DEPENDENCIES (${a.dependencies.length}). The diff adds or changes these in a manifest file. For each one say whether the change needs it, whether the version is pinned the way this repo pins others, and anything you know that makes it risky (abandoned, a licence the project cannot use, a name that looks like a typo of a popular package). Do not claim a vulnerability you did not find evidence for.`, ...a.dependencies.map((d) => `- ${d}`), ""] : []),
    ...relatedBlock,
    `FILES CHANGED (${d.files.length}):`,
    d.stat,
    "",
    d.truncated
      ? `THE DIFF IS TRUNCATED. These files are not shown in full or at all; you may read them in the repo, but say in your verdict that you could not review them from the diff: ${d.omitted.join(", ")}`
      : "THE FULL DIFF:",
    "```diff",
    d.patch.trimEnd(),
    "```",
  ].join("\n");
}

export interface ReviewChoice {
  platform: string;
  /** true when the reviewer differs from the coder in platform or in model, so it is not marking its own homework */
  independent: boolean;
  reason: string;
  coded_by: { platform: string; model?: string } | null;
}

/**
 * Which platform reviews. Precedence: the platform named on the call, the repo's `review_platform`, the global
 * `review_platform`, then any configured platform other than the one that wrote the code, then the analysis platform.
 * `independent` says whether the result differs from the coder in platform or model.
 */
export function chooseReviewer(a: { taskId: string; projectRoot: string; explicit?: string; model?: string; fallback: string }): ReviewChoice {
  const cfg = loadConfig();
  const coded = latestDispatch(a.taskId, "coding");
  const coded_by = coded ? { platform: coded.platform, model: coded.model } : null;
  const configured = projectConfig(a.projectRoot)?.review_platform ?? cfg.review_platform;
  const others = [...new Set([cfg.default_platform, ...Object.keys(cfg.platforms)])].filter((p) => p !== coded?.platform);
  const platform = a.explicit ?? configured ?? (coded ? others[0] : undefined) ?? a.fallback;
  const via = a.explicit ? "named on the call" : configured ? "review_platform in config.json" : coded && others[0] ? "another configured platform" : "the analysis platform";
  if (!coded) return { platform, independent: false, coded_by, reason: `No finished coding dispatch is recorded for this task, so independence cannot be checked. Reviewing on ${platform} (${via}).` };
  const otherPlatform = platform !== coded.platform;
  const otherModel = !!a.model && !!coded.model && a.model !== coded.model;
  const independent = otherPlatform || otherModel;
  const why = otherPlatform ? `reviewer ${platform} differs from coder ${coded.platform} (${via})` : otherModel ? `same platform ${platform}, but model ${a.model} differs from the coder's ${coded.model}` : `the reviewer is the same platform${coded.model ? ` and model (${coded.model})` : ""} as the coder`;
  return { platform, independent, coded_by, reason: independent ? why : `NOT independent: ${why}. Set review_platform in config.json, or pass platform or model, to get a second opinion from something else.` };
}
