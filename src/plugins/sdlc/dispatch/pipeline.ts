import { redactSettings, type repoSettings } from "../../../config/config.js";
import { redactForRepo, scanFilesForSecrets } from "../../../config/redact.js";
import { runE2eCommand } from "../../../ai-factory-core/e2e-run.js";
import type { DispatchMeta } from "../stores/dispatch-store.js";
import { changedFiles, porcelainAll } from "./git.js";
import { fingerprintFile, hashFiles, touchedSince, snapshotFrozen } from "./guards.js";
import { verifyAnalysis, codingResult, verifyCoding, verifyTestAuthoring, verifyE2e } from "./verify.js";
import type { StartArgs } from "./runner.js";

export interface PreState {
  fingerprintsBefore: Record<string, string | null>;
  hashesBefore: Record<string, string>;
  frozenSnapshot: ReturnType<typeof snapshotFrozen> | null;
}

export async function snapshotBefore(a: { kind: StartArgs["kind"]; root: string; repos: string[]; writes: boolean; frozenFiles?: string[]; frozenDir: string }): Promise<PreState> {
  const before = a.kind === "analysis" ? await porcelainAll(a.root, a.repos) : [];
  const fingerprintsBefore = Object.fromEntries(before.map((f) => [f, fingerprintFile(a.root, f)]));
  const dirtyBefore = a.writes ? await changedFiles(a.root) : [];
  const hashesBefore = a.writes ? hashFiles(a.root, dirtyBefore) : {};
  const frozenSnapshot = a.frozenFiles?.length ? snapshotFrozen(a.root, a.frozenFiles, a.frozenDir) : null;
  return { fingerprintsBefore, hashesBefore, frozenSnapshot };
}

export interface CheckContext {
  a: StartArgs;
  meta: DispatchMeta;
  code: number | null;
  text: string;
  root: string;
  cfgRoot: string;
  repos: string[];
  settings: ReturnType<typeof repoSettings>;
  pre: PreState;
  writes: boolean;
  timeoutMinutes: number;
}

export async function reviewSession(c: CheckContext): Promise<{ rejected: boolean }> {
  await runChecks(c);
  const m = c.meta;
  return { rejected: !!(m.read_only_violation || m.frozen_test_violation || m.scope_check === "fail") };
}

async function runChecks(c: CheckContext): Promise<void> {
  const { a, meta, code, text, root, cfgRoot, repos, settings, pre, timeoutMinutes } = c;
  const { fingerprintsBefore, hashesBefore, frozenSnapshot } = pre;
  const cfg = { dispatch_timeout_minutes: timeoutMinutes };
    if (a.session) {
      try { await a.session.onFinish(meta, { code, text }); }
      catch (e: any) { meta.error = `verify finalize failed: ${String(e?.message ?? e)}`; }
    } else if (a.kind === "generic") {
      return;
    } else if (a.kind === "analysis") {
      const after = await porcelainAll(root, repos);
      Object.assign(meta, verifyAnalysis({ text, changed: after.filter((f) => fingerprintsBefore[f] !== fingerprintFile(root, f)) }));
    } else {
      const after = await changedFiles(root);
      const touched = touchedSince(root, hashesBefore, after);
      meta.files_changed = after;
      meta.files_touched = touched;
      const rs = redactSettings(cfgRoot);
      if (rs.redact_secrets) {
        const scan = scanFilesForSecrets(root, touched, rs.redact_extra);
        if (Object.keys(scan.found).length) meta.secrets_in_files = scan.found;
      }
      Object.assign(meta, codingResult(text, code));
      if (a.kind === "coding") Object.assign(meta, await verifyCoding({ root, cfgRoot, inWorktree: !!a.workDir, settings: a.scopeCheck ? { ...settings, scope_check: a.scopeCheck } : settings, touched, targetFiles: a.targetFiles, frozenFiles: a.frozenFiles, frozenSnapshot }));
      else if (a.kind === "e2e") Object.assign(meta, verifyE2e({ settings, touched, e2ePaths: a.e2ePaths ?? [] }));
      else Object.assign(meta, verifyTestAuthoring({ settings, touched, testPaths: a.testPaths, prior: meta }));
    }
    if (a.kind === "e2e" && a.e2eCommand && code === 0 && !meta.error && meta.scope_check !== "fail") {
      const r = await runE2eCommand(root, a.e2eCommand, cfg.dispatch_timeout_minutes * 60_000, (text) => redactForRepo(cfgRoot, text)?.text ?? text);
      Object.assign(meta, { e2e_command: a.e2eCommand, e2e_passed: r.passed, e2e_exit_code: r.exit_code, e2e_output: r.output });
    }
}
