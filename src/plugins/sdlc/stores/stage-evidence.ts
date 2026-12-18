import { assessmentRecords, assessmentReport, type AssessmentRecord } from "./assessment-store.js";

type Tier = "small" | "medium" | "large";
type Shift = "below" | "same" | "above";
const TIERS: Tier[] = ["small", "medium", "large"];
const MIN_SAMPLE = 5;
const GAP = 0.25;

export interface StageRow {
  role: string;
  stage_tier: Tier;
  shift: Shift;
  sessions: number;
  reruns: number;
}

export interface StageEvidence {
  rows: StageRow[];
  reading: string;
}

const shiftOf = (task: Tier, stage: Tier): Shift => {
  const d = TIERS.indexOf(stage) - TIERS.indexOf(task);
  return d < 0 ? "below" : d > 0 ? "above" : "same";
};

export function stageEvidence(records: AssessmentRecord[], tasks?: Set<string>): StageEvidence {
  const seen = new Set<string>();
  const groups = new Map<string, StageRow>();
  for (const r of records) {
    if (r.type !== "stage_session" || (tasks && !tasks.has(r.task_id))) continue;
    const shift = shiftOf(r.task_tier, r.stage_tier);
    const key = `${r.role}|${r.stage_tier}|${shift}`;
    const row = groups.get(key) ?? { role: r.role, stage_tier: r.stage_tier, shift, sessions: 0, reruns: 0 };
    row.sessions++;
    const run = `${r.task_id}|${r.role}`;
    if (seen.has(run)) row.reruns++;
    seen.add(run);
    groups.set(key, row);
  }
  const rows = [...groups.values()].sort((a, b) => a.role.localeCompare(b.role) || TIERS.indexOf(a.stage_tier) - TIERS.indexOf(b.stage_tier));
  return { rows, reading: read(rows) };
}

const rate = (rs: StageRow[]) => rs.reduce((n, r) => n + r.reruns, 0) / rs.reduce((n, r) => n + r.sessions, 0);
const total = (rs: StageRow[]) => rs.reduce((n, r) => n + r.sessions, 0);

function read(rows: StageRow[]): string {
  const roles = [...new Set(rows.map((r) => r.role))];
  const notes: string[] = [];
  for (const role of roles) {
    const mine = rows.filter((r) => r.role === role);
    const below = mine.filter((r) => r.shift === "below"), level = mine.filter((r) => r.shift === "same");
    if (!below.length || total(below) < MIN_SAMPLE || total(level) < MIN_SAMPLE) continue;
    const gap = rate(below) - rate(level);
    if (gap >= GAP) notes.push(`The ${role} stage below the task tier is re-run ${Math.round(rate(below) * 100)}% of the time against ${Math.round(rate(level) * 100)}% at the task tier. Consider an offset of 0 for ${role} in STAGE_OFFSETS.`);
  }
  if (notes.length) return notes.join(" ");
  return `Too few sessions to compare a lowered stage with one at the task tier (${MIN_SAMPLE} of each needed), or no sign that a lowered stage is re-run more. Nothing changes by itself; change STAGE_OFFSETS yourself.`;
}

export function stageEvidenceReport(opts: { projectRoot?: string } = {}): StageEvidence {
  const tasks = opts.projectRoot ? new Set(assessmentReport(opts).map((r) => r.task_id)) : undefined;
  return stageEvidence(assessmentRecords(), tasks);
}

export function formatStageEvidence(ev: StageEvidence): string {
  if (!ev.rows.length) return "(no stage sessions logged yet; they are recorded when a task advances)";
  const head = "stage".padEnd(16) + "tier".padEnd(8) + "vs task".padEnd(9) + "sessions  re-runs";
  const lines = ev.rows.map((r) => r.role.padEnd(16) + r.stage_tier.padEnd(8) + r.shift.padEnd(9) + `${r.sessions}`.padEnd(10) + r.reruns);
  return [head, ...lines, "", ev.reading].join("\n");
}
