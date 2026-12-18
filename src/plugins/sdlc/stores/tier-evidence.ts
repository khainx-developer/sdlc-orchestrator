import { assessmentReport, type AssessmentRow } from "./assessment-store.js";
import { usageSummary, type UsageRow } from "./usage.js";

type TierName = "small" | "medium" | "large";
const TIERS: TierName[] = ["small", "medium", "large"];
const MIN_SAMPLE = 5;
const GAP = 0.25;

export interface TierStats {
  tasks: number;
  finished: number;
  first_pass: number;
  retries: number;
  test_failures: number;
  cost_per_finished: number | null;
}

export interface TierEvidence {
  by_tier: Record<TierName, TierStats>;
  unrouted: number;
  raised_by_floors: number;
  reading: string;
}

const pct = (x: number) => `${Math.round(x * 100)}%`;
const rank = (t: TierName) => TIERS.indexOf(t);

export function tierEvidence(rows: AssessmentRow[], costByTask: Record<string, UsageRow>): TierEvidence {
  const by_tier = Object.fromEntries(TIERS.map((t) => [t, { tasks: 0, finished: 0, first_pass: 0, retries: 0, test_failures: 0, cost_per_finished: null as number | null }])) as Record<TierName, TierStats>;
  const spent: Record<TierName, number> = { small: 0, medium: 0, large: 0 };
  let unrouted = 0, raised = 0;
  for (const r of rows) {
    if (!r.tier) { unrouted++; continue; }
    const s = by_tier[r.tier];
    s.tasks++;
    const suggested = r.assessment?.suggested_tier as TierName | undefined;
    if (suggested && rank(r.tier) > rank(suggested)) raised++;
    spent[r.tier] += costByTask[r.task_id]?.cost_usd ?? 0;
    if (!r.outcome || r.outcome.stage !== "done") continue;
    s.finished++;
    s.retries += r.outcome.retry_count;
    s.test_failures += r.outcome.test_failures;
    if (r.outcome.retry_count === 0 && r.outcome.test_failures === 0) s.first_pass++;
  }
  for (const t of TIERS) if (by_tier[t].finished) by_tier[t].cost_per_finished = spent[t] / by_tier[t].finished;
  return { by_tier, unrouted, raised_by_floors: raised, reading: read(by_tier) };
}

function read(b: Record<TierName, TierStats>): string {
  const small = b.small, large = b.large;
  if (small.finished < MIN_SAMPLE || large.finished < MIN_SAMPLE)
    return `Too few finished tasks to judge (small ${small.finished}, large ${large.finished}; ${MIN_SAMPLE} of each needed).`;
  const gap = small.first_pass / small.finished - large.first_pass / large.finished;
  if (gap <= -GAP)
    return `The small tier passes first time ${pct(small.first_pass / small.finished)} of the time against ${pct(large.first_pass / large.finished)} for the large tier: it retries much more. Consider whether the assessment rates difficulty too low. Nothing changes by itself; change the policy thresholds or the tier groups yourself.`;
  return "No sign that the small tier does worse than the large tier. A saving on cost is real only if the first-pass rates stay close.";
}

export function tierEvidenceReport(opts: { projectRoot?: string } = {}): TierEvidence {
  const rows = assessmentReport(opts);
  return tierEvidence(rows, usageSummary().by_task);
}

export function formatTierEvidence(ev: TierEvidence): string {
  const head = "tier".padEnd(8) + "tasks  finished  first-pass  retries  test-fails  cost/finished";
  const lines = TIERS.map((t) => {
    const s = ev.by_tier[t];
    const fp = s.finished ? pct(s.first_pass / s.finished) : "-";
    return t.padEnd(8) + `${s.tasks}`.padEnd(7) + `${s.finished}`.padEnd(10) + fp.padEnd(12) + `${s.retries}`.padEnd(9) + `${s.test_failures}`.padEnd(12) + (s.cost_per_finished === null ? "-" : `$${s.cost_per_finished.toFixed(2)}`);
  });
  return [head, ...lines, "", `Raised above the assessment's own suggestion by a floor: ${ev.raised_by_floors}. Not routed yet: ${ev.unrouted}.`, "", ev.reading].join("\n");
}
