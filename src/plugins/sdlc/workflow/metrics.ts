import { normRoot } from "../../../shared/paths.js";
import type { Workflow } from "./service.js";

export interface ProcessStats {
  scope: { repo: string | null; days: number | null };
  tasks: { total: number; done: number; bugs: number; open: number };
  stage_hours: { stage: string; stays: number; median: number; p90: number }[];
  cycle_hours: { count: number; median: number | null; p90: number | null };
  review: { tasks: number; first_pass: number; rate: number | null; cycles_per_task: number | null };
  ci: { tasks: number; first_pass: number; rate: number | null; retries: number };
  deploys: { tracked: number; first_pass: number; rate: number | null; hours_to_verified: { count: number; median: number | null } };
  retries_per_task: number | null;
}

const hours = (a: string, b: string) => Math.max(0, (Date.parse(b) - Date.parse(a)) / 3_600_000);
const round = (n: number) => Math.round(n * 10) / 10;
function pct(sorted: number[], p: number): number { return sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)] : 0; }
const rate = (a: number, b: number) => (b ? Math.round((a / b) * 100) / 100 : null);

export function processStats(wf: Workflow, o: { projectRoot?: string; days?: number } = {}): ProcessStats {
  const root = o.projectRoot ? normRoot(o.projectRoot) : null;
  const since = o.days !== undefined ? new Date(Date.now() - o.days * 86_400_000).toISOString() : null;
  const tasks = (wf.db.prepare("SELECT task_id, stage, kind, created_at, retry_count FROM tasks WHERE (?1 IS NULL OR project_root=?1) AND (?2 IS NULL OR created_at>=?2)").all(root, since) as any[]);
  const ids = new Set<string>(tasks.map((t) => t.task_id));
  const byTask = <T extends { task_id: string }>(rows: T[]) => { const m = new Map<string, T[]>(); for (const r of rows) if (ids.has(r.task_id)) (m.get(r.task_id) ?? m.set(r.task_id, []).get(r.task_id)!).push(r); return m; };

  const trans = byTask(wf.db.prepare("SELECT task_id, from_stage, to_stage, created_at FROM transitions ORDER BY id").all() as any[]);
  const perStage = new Map<string, number[]>();
  const cycle: number[] = [];
  for (const t of tasks) {
    let entered: string = t.created_at;
    for (const x of trans.get(t.task_id) ?? []) {
      if (x.from_stage) (perStage.get(x.from_stage) ?? perStage.set(x.from_stage, []).get(x.from_stage)!).push(hours(entered, x.created_at));
      entered = x.created_at;
      if (x.to_stage === "done") cycle.push(hours(t.created_at, x.created_at));
    }
  }
  const stage_hours = [...perStage].map(([stage, h]) => { const s = [...h].sort((a, b) => a - b); return { stage, stays: s.length, median: round(pct(s, 0.5)), p90: round(pct(s, 0.9)) }; });
  const c = [...cycle].sort((a, b) => a - b);

  const reviews = byTask(wf.db.prepare("SELECT task_id, verdict FROM review_cycles ORDER BY id").all() as any[]);
  const rFirst = [...reviews.values()].filter((r) => r[0].verdict === "approve").length;
  const rTotal = [...reviews.values()].reduce((n, r) => n + r.length, 0);
  const ciRows = byTask(wf.db.prepare("SELECT task_id, state FROM ci_cycles ORDER BY id").all() as any[]);
  const ciFirst = [...ciRows.values()].filter((r) => r[0].state === "passed").length;
  const depRows = byTask(wf.db.prepare("SELECT task_id, environment, state, created_at, updated_at FROM deployments WHERE kind='deploy' ORDER BY id").all() as any[]);
  const tracks = new Map<string, any[]>();
  for (const [id, rows] of depRows) for (const r of rows) (tracks.get(`${id}/${r.environment}`) ?? tracks.set(`${id}/${r.environment}`, []).get(`${id}/${r.environment}`)!).push(r);
  const settled = [...tracks.values()].filter((r) => r.some((x) => ["passed", "unverified", "failed"].includes(x.state)));
  const depFirst = settled.filter((r) => r.find((x) => x.state !== "cancelled")?.state === "passed").length;
  const toVerified = settled.flatMap((r) => { const ok = r.find((x) => x.state === "passed"); return ok ? [hours(r[0].created_at, ok.updated_at)] : []; }).sort((a, b) => a - b);
  const withRetries = tasks;

  return {
    scope: { repo: root, days: o.days ?? null },
    tasks: { total: tasks.length, done: tasks.filter((t) => t.stage === "done").length, bugs: tasks.filter((t) => t.kind === "bug").length, open: tasks.filter((t) => !["done", "cancelled"].includes(t.stage)).length },
    stage_hours,
    cycle_hours: { count: c.length, median: c.length ? round(pct(c, 0.5)) : null, p90: c.length ? round(pct(c, 0.9)) : null },
    review: { tasks: reviews.size, first_pass: rFirst, rate: rate(rFirst, reviews.size), cycles_per_task: reviews.size ? round(rTotal / reviews.size) : null },
    ci: { tasks: ciRows.size, first_pass: ciFirst, rate: rate(ciFirst, ciRows.size), retries: [...ciRows.values()].reduce((n, r) => n + Math.max(0, r.length - 1), 0) },
    deploys: { tracked: settled.length, first_pass: depFirst, rate: rate(depFirst, settled.length), hours_to_verified: { count: toVerified.length, median: toVerified.length ? round(pct(toVerified, 0.5)) : null } },
    retries_per_task: withRetries.length ? round(tasks.reduce((n, t) => n + (t.retry_count ?? 0), 0) / withRetries.length) : null,
  };
}

export function formatProcessStats(s: ProcessStats): string {
  const p = (r: number | null) => (r === null ? "no data" : `${Math.round(r * 100)}%`);
  const L = [`Process numbers${s.scope.repo ? ` for ${s.scope.repo}` : ""}${s.scope.days !== null ? `, tasks created in the last ${s.scope.days} day(s)` : ""}`, ""];
  L.push(`Tasks: ${s.tasks.total} (${s.tasks.done} done, ${s.tasks.open} open, ${s.tasks.bugs} bug)`);
  L.push(s.cycle_hours.count ? `Created to done: median ${s.cycle_hours.median} h, 90th percentile ${s.cycle_hours.p90} h (${s.cycle_hours.count} task(s))` : "Created to done: no finished task yet");
  if (s.stage_hours.length) { L.push("", "Time in each stage (hours):"); for (const x of s.stage_hours) L.push(`  ${x.stage.padEnd(16)} median ${String(x.median).padStart(6)}  p90 ${String(x.p90).padStart(6)}  (${x.stays} stay(s))`); }
  L.push("", `AI review passed the first time: ${p(s.review.rate)} (${s.review.first_pass} of ${s.review.tasks} task(s)); ${s.review.cycles_per_task ?? "-"} review(s) per task`);
  L.push(`CI passed the first time: ${p(s.ci.rate)} (${s.ci.first_pass} of ${s.ci.tasks} task(s)); ${s.ci.retries} re-run(s) after a first report`);
  if (s.deploys.tracked) L.push(`Deploys verified the first time: ${p(s.deploys.rate)} (${s.deploys.first_pass} of ${s.deploys.tracked} environment(s)); deploy to verified: median ${s.deploys.hours_to_verified.median ?? "-"} h (${s.deploys.hours_to_verified.count})`);
  L.push(`Test retries per task: ${s.retries_per_task ?? "-"}`);
  L.push("", "Whether a human overruled an approving review: see `reviews stats`.");
  return L.join("\n");
}
