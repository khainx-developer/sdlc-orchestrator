import { outsideScope, pathAllowed } from "./guards.js";

export interface PlanDrift {
  unplanned: string[];
  untouched: string[];
}

export function planDrift(diffFiles: string[], planned: string[], allow: string[] = []): PlanDrift {
  if (!planned.length) return { unplanned: [], untouched: [] };
  return {
    unplanned: outsideScope(diffFiles, [...planned, ...allow]),
    untouched: planned.filter((p) => !diffFiles.some((f) => pathAllowed(f, [p]))),
  };
}

const MAX_LISTED = 15;
const list = (files: string[]) => files.slice(0, MAX_LISTED).map((f) => `- ${f}`).concat(files.length > MAX_LISTED ? [`- ... and ${files.length - MAX_LISTED} more`] : []);

export function planDriftBlock(d: PlanDrift): string[] {
  if (!d.unplanned.length && !d.untouched.length) return [];
  return [
    "PLAN SCOPE CHECK (computed by the server from the plan's \"Files touched\" list and this diff; it is a fact, not a finding). Say under \"Plan compliance\" whether each difference is justified.",
    ...(d.unplanned.length ? [`In the diff but not in the plan (${d.unplanned.length}). New tests the plan did not list are expected here; anything else is scope drift:`, ...list(d.unplanned)] : []),
    ...(d.untouched.length ? [`In the plan but not in the diff (${d.untouched.length}). A step may be missing:`, ...list(d.untouched)] : []),
    "",
  ];
}
