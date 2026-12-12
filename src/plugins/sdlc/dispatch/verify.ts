import { repoSettings, worktreeSettings } from "../../../config/config.js";
import type { DispatchMeta } from "../stores/dispatch-store.js";
import { isSparse, sparseList, inSparseSet, sparseDirs, widenSparse } from "./checkout.js";
import { parseCodingResult, extractArtifact } from "./prompt.js";
import { pathAllowed, outsideScope, frozenViolations } from "./guards.js";

type RepoSettings = ReturnType<typeof repoSettings>;

export function verifyAnalysis(a: { text: string; changed: string[] }): Partial<DispatchMeta> {
  const out: Partial<DispatchMeta> = { artifact: extractArtifact(a.text) };
  if (a.changed.length) out.read_only_violation = a.changed; // the platform could not (or did not) keep the session read-only
  return out;
}

export function codingResult(text: string, exitCode: number | null): Partial<DispatchMeta> {
  const r = parseCodingResult(text);
  if (!r) return { success: exitCode === 0, summary: "(no sdlc-result block in output; inferred from exit code)" };
  const out: Partial<DispatchMeta> = { success: r.success, summary: r.summary, needs_clarification: r.needs_clarification, question: r.question, pr_number: r.pr_number };
  if (r.spec_wrong) Object.assign(out, { spec_wrong: true, spec_issue: r.spec_issue ?? "(the session reported a wrong spec but gave no detail)", success: false });
  return out;
}

export interface CodingCheck {
  root: string;
  cfgRoot: string;
  inWorktree: boolean;
  settings: RepoSettings;
  touched: string[];
  targetFiles?: string[];
  frozenFiles?: string[];
  frozenSnapshot: Record<string, string> | null;
}

export async function verifyCoding(a: CodingCheck): Promise<Partial<DispatchMeta>> {
  const out: Partial<DispatchMeta> = {};
  const mode = a.settings.scope_check;
  if (a.frozenSnapshot) {
    const bad = frozenViolations(a.root, a.frozenSnapshot);
    if (bad.length) out.frozen_test_violation = bad;
  }
  const frozen = new Set(a.frozenFiles ?? []);
  const scope = a.targetFiles?.length ? [...a.targetFiles, ...a.settings.scope_allow] : [];
  let outside = mode === "off" ? [] : outsideScope(a.touched.filter((f) => !frozen.has(f)), scope);
  let widened: string[] = [];
  if (outside.length && a.inWorktree && worktreeSettings(a.cfgRoot).sparse && await isSparse(a.root)) {
    const have = await sparseList(a.root);
    widened = outside.filter((f) => !inSparseSet(f, have));
    if (widened.length) {
      const dirs = sparseDirs(widened);
      try { await widenSparse(a.root, dirs); out.sparse_widened = dirs; }
      catch (e: any) { out.sparse_widen_error = String(e.stderr || e.message).slice(0, 300); }
      outside = outside.filter((f) => !widened.includes(f));
    }
  }
  if (outside.length || widened.length) { out.scope_violation = [...outside, ...widened]; out.scope_check = outside.length && mode === "fail" ? "fail" : "warn"; }
  return out;
}

export function verifyTestAuthoring(a: { settings: RepoSettings; touched: string[]; testPaths?: string[]; prior: Pick<DispatchMeta, "spec_wrong" | "needs_clarification" | "error"> }): Partial<DispatchMeta> {
  const out: Partial<DispatchMeta> = {};
  const inScope = a.testPaths?.length ? a.touched.filter((f) => pathAllowed(f, a.testPaths!)) : a.touched;
  out.frozen_files = inScope;
  if (!inScope.length && !a.prior.spec_wrong && !a.prior.needs_clarification && !a.prior.error) out.error = "test-authoring session wrote no test files";
  const mode = a.settings.scope_check;
  const outside = mode === "off" || !a.testPaths?.length ? [] : a.touched.filter((f) => !pathAllowed(f, [...a.testPaths!, ...a.settings.scope_allow]));
  if (outside.length) { out.scope_violation = outside; out.scope_check = mode === "fail" ? "fail" : "warn"; }
  return out;
}

export function verifyE2e(a: { settings: RepoSettings; touched: string[]; e2ePaths: string[] }): Partial<DispatchMeta> {
  const out: Partial<DispatchMeta> = { e2e_files: a.touched.filter((f) => pathAllowed(f, a.e2ePaths)) };
  const outside = a.touched.filter((f) => !pathAllowed(f, [...a.e2ePaths, ...a.settings.scope_allow]));
  if (outside.length) { out.scope_violation = outside; out.scope_check = "fail"; }
  return out;
}
