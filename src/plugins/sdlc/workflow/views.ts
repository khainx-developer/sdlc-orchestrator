import { normRoot } from "../../../shared/paths.js";
import { featureState } from "../../../config/config.js";
import { readDispatchMeta } from "../stores/dispatch-store.js";
import { usageSummary } from "../stores/usage.js";
import { budgetStatus } from "../stores/budget.js";
import { parseOpenQuestions } from "./questions.js";
import type { Workflow } from "./service.js";

const now = () => new Date().toISOString();

export class Views {
  constructor(private wf: Workflow) {}

  taskView(task_id: string) {
    const task = this.wf.getTask(task_id);
    const pol = this.wf.policy();
    let dispatch: { dispatch_id: string; kind: string; platform: string; status: string; duration_ms?: number } | null = null;
    if (task.dispatch_id) {
      try { const m = readDispatchMeta(task.dispatch_id); dispatch = { dispatch_id: m.dispatch_id, kind: m.kind, platform: m.platform, status: m.status, duration_ms: m.duration_ms }; } catch { /* record pruned */ }
    }
    return {
      task,
      stages: pol.stages,
      terminal_stages: pol.terminal_stages,
      transitions: this.wf.validTransitions(task_id),
      reviews: this.wf.reviewHistory(task_id),
      bug: this.wf.bugs.view(task_id),
      pr_feedback: featureState(task.project_root, "pr_feedback").on ? this.wf.prFeedback.list(task_id) : null,
      ci: featureState(task.project_root, "ci_gate").on ? { ...this.wf.ciStatus(task_id), history: this.wf.ciHistory(task_id) } : null,
      gate: this.wf.pendingGates().find((g) => g.task_id === task_id) ?? null,
      documents: (task.artifacts as { stage: string }[]).map((a) => ({ stage: a.stage, versions: this.wf.artifactVersions(task_id, a.stage) })),
      dispatch,
      questions: this.currentQuestions(task_id, task.stage),
      cost: { usage: usageSummary({ taskId: task_id }).total, budget: budgetStatus(task_id, task.project_root) },
    };
  }

  costView(days?: number) {
    const s = usageSummary({ days });
    const tasks = Object.entries(s.by_task).map(([task_id, row]) => {
      let t: { title: string; stage: string; project_root: string } | null = null;
      try { const x = this.wf.shape(this.wf.row(task_id)); t = { title: x.title, stage: x.stage, project_root: x.project_root }; } catch { /* task deleted: its sessions still count */ }
      return { task_id, title: t?.title ?? "(deleted task)", stage: t?.stage ?? null, project_root: t?.project_root ?? null, ...row };
    }).sort((a, b) => (b.cost_usd - a.cost_usd) || (b.input_tokens + b.output_tokens - a.input_tokens - a.output_tokens));
    return { total: s.total, by_kind: s.by_kind, by_platform: s.by_platform, tasks, note: s.note };
  }

  private currentQuestions(task_id: string, stage: string) {
    try {
      const a = this.wf.getArtifact(task_id, stage);
      const questions = parseOpenQuestions(a.content).map((x) => ({ id: x.id, question: x.question, why: x.why, suggested: x.suggested }));
      return { stage, version: a.version, questions };
    } catch { return null; }
  }

  runs(limit = 10) { return this.wf.autonomy.listRuns(limit); }

  taskRepos(): string[] {
    return (this.wf.db.prepare("SELECT DISTINCT project_root AS r FROM tasks ORDER BY r").all() as { r: string }[]).map((x) => x.r);
  }

  inbox(project_root?: string) {
    const only = project_root ? normRoot(project_root) : null;
    const mine = (root: string) => !only || root === only;
    const pending = this.wf.listTasks({ project_root }).filter((t) => mine(t.project_root));
    const questions: object[] = [];
    for (const t of pending) {
      let q;
      try { q = parseOpenQuestions(this.wf.getArtifact(t.task_id, t.stage).content); } catch { continue; } // no document yet, or unreadable
      if (q.length) questions.push({ task_id: t.task_id, title: t.title, stage: t.stage, project_root: t.project_root, count: q.length, questions: q.map((x) => ({ id: x.id, question: x.question, suggested: x.suggested })) });
    }
    const brief = (t: (typeof pending)[number]) => ({ task_id: t.task_id, title: t.title, stage: t.stage, project_root: t.project_root });
    return {
      approvals: this.wf.pendingGates().filter((g) => mine(g.project_root)),
      questions,
      attention: pending.filter((t) => t.needs_attention && !t.parked_reason).map((t) => ({ ...brief(t), retry_count: t.retry_count })),
      parked: pending.filter((t) => t.parked_reason).map((t) => ({ ...brief(t), reason: t.parked_reason, parked_at: t.parked_at })),
    };
  }

  fileOverlaps(task_id: string, files: string[]) {
    const t = this.wf.shape(this.wf.row(task_id));
    return this.wf.listPending(t.project_root)
      .filter((o) => o.task_id !== task_id)
      .map((o) => ({ task_id: o.task_id, title: o.title, base_branch: o.base_branch, same_base: o.base_branch === t.base_branch, files: o.target_files.filter((f) => files.includes(f)) }))
      .filter((o) => o.files.length);
  }

  searchPrecedent(query: string, project_root?: string, limit = 10) {
    const q = query
      .replace(/[^\p{L}\p{N}\s]/gu, " ")
      .split(/\s+/)
      .filter(Boolean)
      .map((w) => `"${w}"`)
      .join(" OR ");
    if (!q) return [];
    const root = project_root ? normRoot(project_root) : null;
    const sql = `SELECT kind, task_id, stage, snippet(search_fts, 4, '[', ']', '...', 24) AS snippet FROM search_fts
      WHERE search_fts MATCH ? ${project_root ? "AND project_root = ?" : ""} ORDER BY rank LIMIT ?`;
    const rows = this.wf.db.prepare(sql).all(...(root ? [q, root, limit] : [q, limit]));
    this.wf.db.prepare("INSERT INTO search_log (query,project_root,hits,created_at) VALUES (?,?,?,?)").run(query, root, rows.length, now());
    return rows;
  }

  reviewSignal(project_root: string) {
    const root = normRoot(project_root);
    const pol = this.wf.policy();
    const last = (this.wf.db.prepare("SELECT MAX(created_at) AS t FROM review_marks WHERE project_root=?").get(root) as any).t as string | null;
    const since = last ?? "";
    const edge = (this.wf.db
      .prepare("SELECT COUNT(*) AS n FROM edge_cases e JOIN tasks t ON t.task_id=e.task_id WHERE t.project_root=? AND e.created_at>?")
      .get(root, since) as any).n as number;
    const exhausted = pol.max_test_retries > 0
      ? ((this.wf.db
          .prepare("SELECT COUNT(*) AS n FROM tasks WHERE project_root=? AND retry_count>=? AND updated_at>?")
          .get(root, pol.max_test_retries, since) as any).n as number)
      : 0;
    const problems = edge + exhausted;
    const threshold = pol.edge_case_review_after;
    const due = threshold > 0 && problems >= threshold;
    const pending_candidates = this.wf.candidates.pendingCount(root);
    return {
      due, problems, edge_cases: edge, retries_exhausted: exhausted, threshold, last_reviewed_at: last,
      pending_candidates,
      message: due
        ? `${problems} problems logged since ${last ? `the last review (${last})` : "the start"} (${edge} edge cases, ${exhausted} tasks out of test retries). Offer edge-case-review to the human as an option; never run it unasked.`
        : threshold === 0 ? "edge-case review prompt is turned off (edge_case_review_after = 0)" : `${problems} of ${threshold} problems since the last review; nothing to offer yet`,
    };
  }

  markReviewed(project_root: string) {
    const ts = now();
    this.wf.db.prepare("INSERT INTO review_marks (project_root,created_at) VALUES (?,?)").run(normRoot(project_root), ts);
    return { ok: true, reviewed_at: ts };
  }

  zeroHitSearches(limit = 50) {
    return this.wf.db.prepare("SELECT query, project_root, created_at FROM search_log WHERE hits=0 ORDER BY id DESC LIMIT ?").all(limit);
  }
}
