import { repoSettings, worktreeSettings } from "../config/config.js";
import type { DispatchMeta } from "../stores/dispatch-store.js";
import { isSparse, sparseList, inSparseSet, sparseDirs, widenSparse } from "./checkout.js";
import { parseCodingResult, extractArtifact } from "./prompt.js";
import { pathAllowed, outsideScope, frozenViolations } from "./guards.js";

/**
 * What to record about a finished session, by kind. Each function looks at what the session did and returns the
 * DispatchMeta fields to set; none of them spawns anything or saves, so each can be tested on its own.
 */
type RepoSettings = ReturnType<typeof repoSettings>;

/** Analysis: the clean artifact, and any file the session changed although it was meant to be read-only. */
export function verifyAnalysis(a: { text: string; changed: string[] }): Partial<DispatchMeta> {
  const out: Partial<DispatchMeta> = { artifact: extractArtifact(a.text) };
  if (a.changed.length) out.read_only_violation = a.changed; // the platform could not (or did not) keep the session read-only
  return out;
}

/** The sdlc-result block of a write session; without one, success is inferred from the exit code. */
export function codingResult(text: string, exitCode: number | null): Partial<DispatchMeta> {
  const r = parseCodingResult(text);
  if (!r) return { success: exitCode === 0, summary: "(no sdlc-result block in output; inferred from exit code)" };
  const out: Partial<DispatchMeta> = { success: r.success, summary: r.summary, needs_clarification: r.needs_clarification, question: r.question, pr_number: r.pr_number };
  if (r.spec_wrong) Object.assign(out, { spec_wrong: true, spec_issue: r.spec_issue ?? "(the session reported a wrong spec but gave no detail)", success: false });
  return out;
}

export interface CodingCheck {
  /** where the session ran */
  root: string;
  /** the repo's key in config (differs from root in a worktree) */
  cfgRoot: string;
  inWorktree: boolean;
  settings: RepoSettings;
  /** files this session changed (content differs from before it started) */
  touched: string[];
  /** the plan's files, dirs or globs; empty = no scope to check */
  targetFiles?: string[];
  frozenFiles?: string[];
  /** hashes taken before the session, when tests are frozen */
  frozenSnapshot: Record<string, string> | null;
}

/** Coding: frozen tests changed, files outside the plan's scope, and sparse-checkout widening for writes outside the checked-out set. */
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
  // sparse worktree: writes outside the checked-out set widen the checkout instead of failing the session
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

/** Test-authoring: the test files written become the frozen set; anything outside the test paths is a scope violation. */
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

/**
 * E2E: the session may only write inside e2e_paths (plus scope_allow). Anything else, production code above all, is a
 * scope violation that fails the dispatch whatever scope_check says: this step verifies a change, it must not make one.
 */
export function verifyE2e(a: { settings: RepoSettings; touched: string[]; e2ePaths: string[] }): Partial<DispatchMeta> {
  const out: Partial<DispatchMeta> = { e2e_files: a.touched.filter((f) => pathAllowed(f, a.e2ePaths)) };
  const outside = a.touched.filter((f) => !pathAllowed(f, [...a.e2ePaths, ...a.settings.scope_allow]));
  if (outside.length) { out.scope_violation = outside; out.scope_check = "fail"; }
  return out;
}
