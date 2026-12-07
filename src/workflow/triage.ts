/**
 * Triage helpers: read the repo-computed flags out of a `triage-analysis` artifact and decide the heavy/light route.
 * One rule, used by the server (create_task, transition checks) and by the eval checks, so they cannot drift apart.
 */

export interface TriageRules {
  /** a task touching at least this many files (computed from the repo) takes the heavy pipeline */
  heavy_files_affected: number;
  /** with no precedent in the repo, this many files are enough for the heavy pipeline */
  heavy_no_precedent_files: number;
}
export const DEFAULT_TRIAGE: TriageRules = { heavy_files_affected: 8, heavy_no_precedent_files: 4 };

export interface ComputedTriage {
  files_affected: number;
  has_precedent: boolean;
  /** the analysis dispatch the numbers came from */
  dispatch_id?: string;
}

/** The part of a task's flags the route depends on. `computed` is present only when a repo analysis supplied the numbers. */
export interface RouteFlags {
  breaking: boolean;
  reversible: boolean;
  requirement_clarity: "high" | "low";
  computed?: ComputedTriage;
}

/** Heavy = breaking OR not reversible OR clarity low OR (computed from the repo) too many files / new ground. Text guesses never trigger the size rules. */
export function routeFor(f: RouteFlags, rules: TriageRules = DEFAULT_TRIAGE): { heavy: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (f.breaking) reasons.push("breaking");
  if (!f.reversible) reasons.push("not reversible");
  if (f.requirement_clarity === "low") reasons.push("low clarity");
  const c = f.computed;
  if (c) {
    if (c.files_affected >= rules.heavy_files_affected) reasons.push(`${c.files_affected} files affected (limit ${rules.heavy_files_affected})`);
    else if (!c.has_precedent && c.files_affected >= rules.heavy_no_precedent_files) reasons.push(`${c.files_affected} files affected and no precedent (limit ${rules.heavy_no_precedent_files})`);
  }
  return { heavy: reasons.length > 0, reasons };
}

/** `files_affected: N` and `has_precedent: yes|no` lines of a triage-analysis artifact; null when either is missing or unreadable. */
export function parseTriageAnalysis(md: string): { files_affected: number; has_precedent: boolean } | null {
  const files = /^\s*files_affected:\s*(\d+)\s*$/im.exec(md);
  const prec = /^\s*has_precedent:\s*(yes|no|true|false)\s*$/im.exec(md);
  if (!files || !prec) return null;
  return { files_affected: Number(files[1]), has_precedent: /^(yes|true)$/i.test(prec[1]) };
}
