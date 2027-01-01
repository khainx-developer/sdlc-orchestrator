import { WorkflowError } from "../../../shared/errors.js";
import type { Workflow } from "./service.js";
import { now } from "../../../shared/values.js";

export const MAX_LESSONS = 3;
const ROUTINE_TEST_FAILURES = 1;
const MAX_FINDINGS = 3000;

export interface LessonSignal {
  kind: "sent_back" | "repeated_test_failure" | "change_request" | "review_parked" | "bug";
  text: string;
  at: string;
}

export interface ProposedLesson {
  rule: string;
  evidence: string;
}

export function parseLessons(markdown: string): ProposedLesson[] {
  const lines = markdown.split(/\r?\n/);
  const at = lines.findIndex((l) => /^##\s+Proposed Decisions\s*$/i.test(l));
  if (at < 0) return [];
  const out: { rule: string; notes: string[] }[] = [];
  for (const l of lines.slice(at + 1)) {
    if (/^#{1,2}\s/.test(l)) break;
    const rule = /^[-*]\s+\*\*L\d+\.\*\*\s+(.+)$/.exec(l);
    if (rule) { out.push({ rule: rule[1].trim(), notes: [] }); continue; }
    const note = /^\s+[-*]\s+((?:Why|Evidence):\s*.+)$/i.exec(l);
    if (note && out.length) out[out.length - 1].notes.push(note[1].trim());
  }
  return out.slice(0, MAX_LESSONS).map((l) => ({ rule: l.rule, evidence: l.notes.join(" ") }));
}

export class Lessons {
  constructor(private wf: Workflow) {}

  private get db() { return this.wf.db; }

  signals(task_id: string): LessonSignal[] {
    const t = this.wf.shape(this.wf.row(task_id));
    const pol = this.wf.policy();
    const order = (s: string) => pol.stages.indexOf(s);
    const moves = this.db.prepare("SELECT from_stage, to_stage, reason, created_at FROM transitions WHERE task_id=? AND from_stage IS NOT NULL ORDER BY id").all(task_id) as { from_stage: string; to_stage: string; reason: string | null; created_at: string }[];
    const back = moves.filter((m) => !pol.terminal_stages.includes(m.to_stage) && order(m.to_stage) >= 0 && order(m.to_stage) < order(m.from_stage));
    const isTestRetry = (m: { from_stage: string; to_stage: string }) => m.from_stage === "test" && m.to_stage === "implementation";
    const asSignal = (kind: LessonSignal["kind"]) => (m: (typeof moves)[number]): LessonSignal => ({ kind, text: `${m.from_stage} -> ${m.to_stage}: ${m.reason ?? "(no reason)"}`, at: m.created_at });
    const changes = this.db.prepare("SELECT request, stage, created_at FROM change_requests WHERE task_id=? ORDER BY id").all(task_id) as { request: string; stage: string | null; created_at: string }[];
    const parked = this.db.prepare("SELECT created_at FROM review_cycles WHERE task_id=? AND action='parked' ORDER BY id").all(task_id) as { created_at: string }[];
    return [
      ...(t.kind === "bug" ? [{ kind: "bug" as const, text: "the task fixes a bug", at: t.created_at }] : []),
      ...back.filter((m) => !isTestRetry(m)).map(asSignal("sent_back")),
      ...back.filter(isTestRetry).slice(ROUTINE_TEST_FAILURES).map(asSignal("repeated_test_failure")),
      ...changes.map((c) => ({ kind: "change_request" as const, text: `the user asked during ${c.stage ?? "the task"}: ${c.request}`, at: c.created_at })),
      ...parked.map((p) => ({ kind: "review_parked" as const, text: "the independent review kept asking for changes", at: p.created_at })),
    ];
  }

  due(task_id: string): boolean {
    if (!this.wf.policy().lesson_mining) return false;
    const last = (this.db.prepare("SELECT MAX(created_at) AS at FROM lesson_runs WHERE task_id=?").get(task_id) as { at: string | null }).at ?? "";
    return this.signals(task_id).some((s) => s.at > last);
  }

  evidence(task_id: string): string {
    const t = this.wf.getTask(task_id);
    const findings = this.wf.reviewHistory(task_id).filter((r) => r.action !== "clean").map((r) => `Review ${r.cycle}:\n${r.findings.slice(0, MAX_FINDINGS)}`);
    const edge = this.db.prepare("SELECT description, decision FROM edge_cases WHERE task_id=? ORDER BY id").all(task_id) as { description: string; decision: string }[];
    const cause = this.wf.bugs.view(task_id)?.root_cause;
    const part = (title: string, items: string[]) => (items.length ? [`${title}:`, ...items.map((i) => `- ${i}`), ""] : []);
    return [
      `Branch with the finished change: ${t.branch ?? "(none)"}`, `Base branch: ${t.base_branch ?? "(unknown)"}`, "",
      ...part("Corrections", this.signals(task_id).map((s) => `[${s.kind}] ${s.text}`)),
      ...part("Answers and judgment calls", edge.map((e) => `${e.description} -> ${e.decision}`)),
      ...part("Root cause", cause ? [cause] : []),
      ...part("Review findings that sent the work back", findings),
    ].join("\n").trim();
  }

  markRun(task_id: string, dispatch_id: string | null) {
    this.db.prepare("INSERT INTO lesson_runs (task_id,dispatch_id,created_at) VALUES (?,?,?)").run(task_id, dispatch_id, now());
  }

  park(task_id: string, dispatch_id: string, markdown: string): { parked: { id: number; rule: string }[]; skipped: string[] } {
    const t = this.wf.getTask(task_id);
    const parked: { id: number; rule: string }[] = [];
    const skipped: string[] = [];
    for (const l of parseLessons(markdown)) {
      try {
        const r = this.wf.candidates.record({ project_root: t.project_root, target: "decision", note: l.rule, evidence: `${l.evidence} (proposed by ${dispatch_id})`, task_id });
        if ("duplicate" in r && r.duplicate) skipped.push(r.message ?? "already known");
        else parked.push({ id: r.id!, rule: l.rule });
      } catch (e) {
        if (!(e instanceof WorkflowError)) throw e;
        skipped.push(e.message);
      }
    }
    return { parked, skipped };
  }
}
