import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { dataDir, normRoot } from "../shared/paths.js";
import { readDispatchMeta } from "./dispatch-store.js";

/**
 * Does the AI review add value, or does it rubber-stamp? (docs/architecture.md, decisions.) Two facts are logged, one line each, in
 * review-outcomes.jsonl in the data folder: an AI review was started for a task, and the task then left the review stage, either
 * sent back to implementation or finished. Pairing them says whether the human accepted or overruled what the reviewer said.
 * The reviewer's verdict is copied into the decision line when it is made, so the numbers survive `dispatches prune`.
 */

export type Verdict = "approve" | "changes-requested";
export type Decision = "sent_back" | "done";

export interface ReviewStarted { type: "review"; at: string; task_id: string; dispatch_id: string; project_root: string; platform: string; model?: string; independent: boolean }
export interface DecisionMade {
  type: "decision"; at: string; task_id: string; decision: Decision; reason: string;
  /** the AI review this decision answers; the reviewer's verdict is null when the review failed or printed no verdict */
  review_dispatch_id: string; verdict: Verdict | null; project_root: string; platform: string; independent: boolean;
}
type Line = ReviewStarted | DecisionMade;

const file = () => join(dataDir(), "review-outcomes.jsonl");

function readLines(): Line[] {
  if (!existsSync(file())) return [];
  const out: Line[] = [];
  for (const raw of readFileSync(file(), "utf8").split(/\r?\n/)) {
    if (!raw.trim()) continue;
    try { const l = JSON.parse(raw); if (l?.type === "review" || l?.type === "decision") out.push(l); } catch { /* a torn line */ }
  }
  return out;
}

const append = (l: Line) => appendFileSync(file(), JSON.stringify(l) + "\n");

/** The verdict in a review document ("## Verdict" then "approve" or "changes-requested"), or null. */
export function parseVerdict(markdown: string | undefined): Verdict | null {
  const m = /^#{1,6}\s*Verdict\s*\r?\n+\s*[*_`]*\s*(approve|changes-requested)\b/im.exec(markdown ?? "");
  return m ? (m[1].toLowerCase() as Verdict) : null;
}

/** Log that an AI review of a task was started. */
export function recordReviewStarted(r: { task_id: string; dispatch_id: string; project_root: string; platform: string; model?: string; independent: boolean }): void {
  append({ type: "review", at: new Date().toISOString(), ...r, project_root: normRoot(r.project_root) });
}

/**
 * Log that the task left the review stage, answering the latest AI review of it that no earlier decision used. Returns the line
 * written, or null when the task had no unanswered AI review (nothing to learn from this decision). Never throws: tracking must
 * not break a stage transition.
 */
export function recordHumanDecision(task_id: string, decision: Decision, reason: string): DecisionMade | null {
  try {
    const lines = readLines();
    const used = new Set(lines.filter((l): l is DecisionMade => l.type === "decision" && l.task_id === task_id).map((l) => l.review_dispatch_id));
    const reviews = lines.filter((l): l is ReviewStarted => l.type === "review" && l.task_id === task_id && !used.has(l.dispatch_id));
    const rv = reviews[reviews.length - 1];
    if (!rv) return null;
    let verdict: Verdict | null = null;
    try { const m = readDispatchMeta(rv.dispatch_id); verdict = m.status === "completed" ? parseVerdict(m.artifact ?? m.output) : null; } catch { /* dispatch folder gone */ }
    const d: DecisionMade = { type: "decision", at: new Date().toISOString(), task_id, decision, reason, review_dispatch_id: rv.dispatch_id, verdict, project_root: rv.project_root, platform: rv.platform, independent: rv.independent };
    append(d);
    return d;
  } catch { return null; }
}

export interface OutcomeCounts {
  /** AI approved, human accepted (task went on to done) */
  approved_accepted: number;
  /** AI approved, human sent the task back to implementation: the AI approval was overruled */
  approved_overruled: number;
  /** AI asked for changes, human sent it back too */
  changes_agreed: number;
  /** AI asked for changes, human finished the task anyway */
  changes_dismissed: number;
  /** decided, but the review printed no verdict */
  no_verdict: number;
}
const zero = (): OutcomeCounts => ({ approved_accepted: 0, approved_overruled: 0, changes_agreed: 0, changes_dismissed: 0, no_verdict: 0 });

function tally(c: OutcomeCounts, d: DecisionMade) {
  if (!d.verdict) c.no_verdict++;
  else if (d.verdict === "approve") d.decision === "done" ? c.approved_accepted++ : c.approved_overruled++;
  else d.decision === "sent_back" ? c.changes_agreed++ : c.changes_dismissed++;
}

export interface ReviewStats extends OutcomeCounts {
  reviews_started: number;
  /** reviews whose task has not left the review stage yet (or that were never acted on) */
  awaiting_decision: number;
  decided: number;
  approvals_decided: number;
  /** approved_overruled / approvals_decided; null with no approvals to measure */
  overrule_rate: number | null;
  /** of the reviews that asked for changes, the share the human finished anyway; null with none */
  dismissal_rate: number | null;
  /** of all decided reviews with a verdict, the share that approved */
  approve_share: number | null;
  by_platform: Record<string, OutcomeCounts>;
  independent: OutcomeCounts;
  not_independent: OutcomeCounts;
  /** one sentence a person can act on */
  reading: string;
  note: string;
}

/** Below this many measured approvals the rate says little. */
const MIN_SAMPLE = 5;
const pct = (x: number | null) => (x === null ? "n/a" : `${Math.round(x * 100)}%`);

export function reviewStats(o: { projectRoot?: string; days?: number } = {}): ReviewStats {
  const root = o.projectRoot ? normRoot(o.projectRoot) : undefined;
  const since = o.days !== undefined ? new Date(Date.now() - o.days * 86_400_000).toISOString() : undefined;
  const keep = (l: Line) => (!root || normRoot(l.project_root) === root) && (!since || l.at >= since);
  const lines = readLines();
  const reviews = lines.filter((l): l is ReviewStarted => l.type === "review" && keep(l));
  const decisions = lines.filter((l): l is DecisionMade => l.type === "decision" && keep(l));
  const total = zero(), ind = zero(), notInd = zero();
  const by_platform: Record<string, OutcomeCounts> = {};
  for (const d of decisions) { tally(total, d); tally(d.independent ? ind : notInd, d); tally((by_platform[d.platform] ??= zero()), d); }
  const approvals = total.approved_accepted + total.approved_overruled;
  const asked = total.changes_agreed + total.changes_dismissed;
  const withVerdict = approvals + asked;
  const overrule_rate = approvals ? total.approved_overruled / approvals : null;
  const approve_share = withVerdict ? approvals / withVerdict : null;
  let reading: string;
  if (approvals < MIN_SAMPLE) reading = `Too few approved reviews to judge (${approvals} measured, ${MIN_SAMPLE} needed).`;
  else if (overrule_rate === 0 && approve_share !== null && approve_share >= 0.9) reading = `The reviewer approved ${pct(approve_share)} of the time and a human never sent one back: it may be rubber-stamping, or the changes were simply good. Spot-check a few approvals.`;
  else if (overrule_rate! >= 0.25) reading = `A human sent back ${pct(overrule_rate)} of the changes the reviewer approved: the review is missing things people care about.`;
  else reading = `A human overruled ${pct(overrule_rate)} of the reviewer's approvals; the reviewer is not simply approving everything.`;
  return {
    ...total, reviews_started: reviews.length, decided: decisions.length,
    awaiting_decision: reviews.length - decisions.filter((d) => reviews.some((r) => r.dispatch_id === d.review_dispatch_id)).length,
    approvals_decided: approvals, overrule_rate, dismissal_rate: asked ? total.changes_dismissed / asked : null, approve_share,
    by_platform, independent: ind, not_independent: notInd, reading,
    note: "A decision is the task leaving the review stage: sent back to implementation, or done. A task sent back for reasons unrelated to the review still counts as an overrule, and the log cannot tell a human from an agent acting on a human's word. Judge by trend, not by one number.",
  };
}

export function formatStats(s: ReviewStats): string {
  const c = (x: OutcomeCounts) => `approved→accepted ${x.approved_accepted}, approved→sent back ${x.approved_overruled}, changes-requested→sent back ${x.changes_agreed}, changes-requested→finished anyway ${x.changes_dismissed}${x.no_verdict ? `, no verdict ${x.no_verdict}` : ""}`;
  const out = [
    `AI reviews started: ${s.reviews_started}; decided by a human: ${s.decided}; awaiting a decision: ${s.awaiting_decision}`,
    `Overrule rate (human sent back after the AI approved): ${pct(s.overrule_rate)} of ${s.approvals_decided} approvals`,
    `Reviewer approved: ${pct(s.approve_share)} of decided reviews; human finished anyway after changes-requested: ${pct(s.dismissal_rate)}`,
    "",
    c(s),
  ];
  const plats = Object.entries(s.by_platform);
  if (plats.length) { out.push("", "by reviewer platform"); for (const [p, x] of plats) out.push(`  ${p}: ${c(x)}`); }
  if (s.independent.approved_accepted + s.independent.approved_overruled + s.independent.changes_agreed + s.independent.changes_dismissed + s.not_independent.approved_accepted + s.not_independent.approved_overruled + s.not_independent.changes_agreed + s.not_independent.changes_dismissed)
    out.push("", "independent of the coder", `  yes: ${c(s.independent)}`, `  no:  ${c(s.not_independent)}`);
  out.push("", s.reading, "", s.note);
  return out.join("\n");
}
