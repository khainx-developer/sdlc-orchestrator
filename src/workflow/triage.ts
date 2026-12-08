
export interface TriageRules {
  heavy_files_affected: number;
  heavy_no_precedent_files: number;
}
export const DEFAULT_TRIAGE: TriageRules = { heavy_files_affected: 8, heavy_no_precedent_files: 4 };

export interface ComputedTriage {
  files_affected: number;
  has_precedent: boolean;
  dispatch_id?: string;
}

export interface RouteFlags {
  breaking: boolean;
  reversible: boolean;
  requirement_clarity: "high" | "low";
  computed?: ComputedTriage;
}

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

export function parseTriageAnalysis(md: string): { files_affected: number; has_precedent: boolean } | null {
  const files = /^\s*files_affected:\s*(\d+)\s*$/im.exec(md);
  const prec = /^\s*has_precedent:\s*(yes|no|true|false)\s*$/im.exec(md);
  if (!files || !prec) return null;
  return { files_affected: Number(files[1]), has_precedent: /^(yes|true)$/i.test(prec[1]) };
}
