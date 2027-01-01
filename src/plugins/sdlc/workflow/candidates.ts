import { normRoot } from "../../../shared/paths.js";
import { redactSecrets } from "../../../config/redact.js";
import { redactSettings } from "../../../config/config.js";
import { activeDecisions } from "../stores/decisions.js";
import { listNotes } from "../stores/learnings.js";
import { WorkflowError } from "../../../shared/errors.js";
import { DUPLICATE, RANK, SIMILAR, bestMatch, repoStatements, sim, wordSet, type Layer } from "./overlaps.js";
import type { Workflow } from "./service.js";

export const CANDIDATE_LAYERS = ["repo_instruction", "knowledge", "learning"] as const satisfies readonly Layer[];
export const CANDIDATE_TARGETS = [...CANDIDATE_LAYERS, "decision"] as const;
export type CandidateTarget = (typeof CANDIDATE_TARGETS)[number];
export const CANDIDATE_ACTIONS = ["add", "remove", "migrate"] as const;
export type CandidateAction = (typeof CANDIDATE_ACTIONS)[number];
export type CandidateStatus = "pending" | "applied" | "dismissed";

export const MAX_PENDING = 30;
const MAX_NOTE = 600;
const MAX_EVIDENCE = 400;

const now = () => new Date().toISOString();

export interface CandidateRow {
  id: number;
  project_root: string;
  task_id: string | null;
  action: CandidateAction;
  target: CandidateTarget;
  source_layer: Layer | null;
  source_ref: string | null;
  note: string;
  evidence: string | null;
  status: CandidateStatus;
  resolution: string | null;
  created_at: string;
  resolved_at: string | null;
}

const squash = (s: string) => s.replace(/\s+/g, " ").trim();
const noteText = (line: string) => line.replace(/^- \[[^\]]*\]\s*/, "");

const REMOVE_SOURCE: Record<Layer, string> = {
  learning: "read_learnings again (positions shift), find the note, then remove_learning(index)",
  knowledge: "read_knowledge_document, show the page without that statement, and after approval write_knowledge_document with overwrite=true",
  repo_instruction: "none: show the exact lines to delete and let the human edit the repo",
};

function applyWith(r: Pick<CandidateRow, "action" | "target" | "source_layer">): string {
  if (r.action === "remove") return `remove from ${r.target}: ${REMOVE_SOURCE[r.target as Layer]}`;
  const write: Record<CandidateTarget, string> = {
    decision: "record_decision with this candidate_id (it saves the rule and closes the candidate; pass rule or why to use the human's edited wording)",
    learning: "write_learning (omit project_root when it holds for every repo; use the workspace root when it holds for every child repo)",
    knowledge: "write_knowledge_document on the dispatch server (draft in chat and get approval first; see the project-knowledge playbook)",
    repo_instruction: "none: print the text and where it belongs, and let the human commit it to the repo's own instruction files",
  };
  if (r.action === "add") return write[r.target];
  const after = r.target === "repo_instruction" ? "only after the human says it is committed" : "after the new copy is saved";
  return `1) ${write[r.target]}. 2) then, ${after}, remove the original from ${r.source_layer}: ${REMOVE_SOURCE[r.source_layer!]}`;
}

export class Candidates {
  constructor(private readonly wf: Workflow, migrate = true) {
    if (!migrate) return;
    const cols = (this.db.prepare("PRAGMA table_info(memory_candidates)").all() as { name: string }[]).map((c) => c.name);
    for (const [col, ddl] of [["action", "TEXT NOT NULL DEFAULT 'add'"], ["source_layer", "TEXT"], ["source_ref", "TEXT"]] as const)
      if (!cols.includes(col)) this.db.exec(`ALTER TABLE memory_candidates ADD COLUMN ${col} ${ddl}`);
  }

  private get db() { return this.wf.db; }

  record(input: { project_root: string; target: string; note: string; action?: string; source_layer?: string; source_ref?: string; task_id?: string; evidence?: string }) {
    const action = (input.action ?? "add") as CandidateAction;
    if (!(CANDIDATE_ACTIONS as readonly string[]).includes(action)) throw new WorkflowError(`action must be one of ${CANDIDATE_ACTIONS.join(", ")}`);
    if (!(CANDIDATE_TARGETS as readonly string[]).includes(input.target)) throw new WorkflowError(`target must be one of ${CANDIDATE_TARGETS.join(", ")}`);
    const target = input.target as CandidateTarget;
    if (target === "decision" && action !== "add") throw new WorkflowError("a decision is only proposed with action add; to end one, the user retires it (retire_decision)");
    let sourceLayer: Layer | null = null;
    const sourceRef = input.source_ref ? squash(input.source_ref).slice(0, 300) : null;
    if (action === "add") {
      if (input.source_layer || sourceRef) throw new WorkflowError("source_layer and source_ref are only for remove and migrate");
    } else {
      if (!sourceRef) throw new WorkflowError(`${action} needs source_ref: the learning note's text, or the page or file path with a line (knowledge/orders.md:12, CLAUDE.md:30)`);
      if (action === "remove") {
        sourceLayer = target as Layer;
        if (input.source_layer && input.source_layer !== target) throw new WorkflowError("for remove, target is the layer the item lives in; omit source_layer");
      } else {
        if (!(CANDIDATE_LAYERS as readonly string[]).includes(input.source_layer ?? "")) throw new WorkflowError(`migrate needs source_layer (${CANDIDATE_LAYERS.join(", ")}): where the content lives now`);
        sourceLayer = input.source_layer as Layer;
        if (RANK[target as Layer] <= RANK[sourceLayer]) throw new WorkflowError(`migrate moves content to a stronger layer (learning -> knowledge -> repo_instruction); ${sourceLayer} -> ${target} is not`);
      }
    }
    const root = normRoot(input.project_root);
    const extra = redactSettings(input.project_root).redact_extra;
    const clean = (s: string) => redactSecrets(squash(s), extra).text;
    const note = clean(input.note);
    if (!note) throw new WorkflowError("note is empty");
    if (note.length > MAX_NOTE) throw new WorkflowError(`note is ${note.length} characters; keep it to one short statement (max ${MAX_NOTE})`);
    const evidence = input.evidence ? clean(input.evidence).slice(0, MAX_EVIDENCE) : null;
    if (action !== "add" && !evidence) throw new WorkflowError(`${action} needs evidence: what it duplicates (for example "same as CLAUDE.md:12") or why it should move`);
    if (input.task_id) this.wf.getTask(input.task_id);

    const sameProject = this.db.prepare("SELECT * FROM memory_candidates WHERE project_root=?").all(root) as unknown as CandidateRow[];
    const same = (r: CandidateRow) => r.action === action && r.target === target
      && (action === "add" ? squash(r.note).toLowerCase() === note.toLowerCase() : r.source_ref === sourceRef && r.source_layer === sourceLayer);
    const repeat = sameProject.find(same);
    if (repeat) return { ok: true, duplicate: true, id: repeat.id, status: repeat.status, message: `already ${repeat.status === "pending" ? "pending" : repeat.status + " earlier"}; not recorded again` };

    if (action === "add") {
      if (target === "learning") {
        const have = [...listNotes(input.project_root), ...listNotes()].find((n) => noteText(n).toLowerCase() === note.toLowerCase());
        if (have) return { ok: true, duplicate: true, message: "this learning already exists; not recorded" };
      }
      if (target === "decision") {
        const have = activeDecisions(input.project_root).find((d) => d.rule.toLowerCase() === note.toLowerCase() || sim(wordSet(d.rule), wordSet(note)) >= DUPLICATE);
        if (have) return { ok: true, duplicate: true, message: `decision ${have.id} already says this ("${have.rule.slice(0, 120)}"); not recorded` };
      }
      const inRepo = target === "decision" ? null : bestMatch(wordSet(note), repoStatements(input.project_root), DUPLICATE);
      if (inRepo && target !== "repo_instruction")
        return { ok: true, duplicate: true, message: `the repo's instructions already say this (${inRepo.statement.ref}: "${inRepo.statement.text.slice(0, 120)}"); not recorded. If the repo's wording is wrong, propose a change to that file instead.` };
      if (inRepo) return { ok: true, duplicate: true, message: `already in the repo's instructions at ${inRepo.statement.ref}; not recorded` };
    }
    const pending = sameProject.filter((r) => r.status === "pending");
    if (pending.length >= MAX_PENDING)
      throw new WorkflowError(`${pending.length} candidates are already pending for this repo (cap ${MAX_PENDING}); ask the human to review them (list_memory_candidates) before proposing more`);

    const similar: { source: string; id?: number; text: string }[] = [];
    if (action === "add") {
      const mine = wordSet(note);
      for (const r of sameProject.filter((x) => x.status !== "dismissed" && x.action === "add" && x.target === target))
        if (sim(mine, wordSet(r.note)) >= SIMILAR) similar.push({ source: `candidate (${r.status})`, id: r.id, text: r.note });
      if (target === "learning")
        for (const n of [...listNotes(input.project_root), ...listNotes()])
          if (sim(mine, wordSet(noteText(n))) >= SIMILAR) similar.push({ source: "existing learning", text: noteText(n) });
    }

    const info = this.db
      .prepare("INSERT INTO memory_candidates (project_root,task_id,action,target,source_layer,source_ref,note,evidence,status,created_at) VALUES (?,?,?,?,?,?,?,?,'pending',?)")
      .run(root, input.task_id ?? null, action, target, sourceLayer, sourceRef, note, evidence, now());
    return {
      ok: true, id: Number(info.lastInsertRowid), pending: pending.length + 1,
      ...(similar.length ? { similar, message: "recorded, but it resembles an existing item: when you review, suggest merging or dropping one" } : {}),
    };
  }

  list(project_root: string, status: CandidateStatus | "all" = "pending") {
    const root = normRoot(project_root);
    const rows = (status === "all"
      ? this.db.prepare("SELECT * FROM memory_candidates WHERE project_root=? ORDER BY id").all(root)
      : this.db.prepare("SELECT * FROM memory_candidates WHERE project_root=? AND status=? ORDER BY id").all(root, status)) as unknown as CandidateRow[];
    const count = (pick: (r: CandidateRow) => string, keys: readonly string[]) => Object.fromEntries(keys.map((k) => [k, rows.filter((r) => pick(r) === k).length]));
    return {
      count: rows.length,
      by_action: count((r) => r.action, CANDIDATE_ACTIONS),
      by_target: count((r) => r.target, CANDIDATE_TARGETS),
      candidates: rows.map((r) => ({ ...r, apply_with: applyWith(r) })),
    };
  }

  pendingCount(project_root: string): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM memory_candidates WHERE project_root=? AND status='pending'").get(normRoot(project_root)) as any).n as number;
  }

  private pendingRow(id: number): CandidateRow {
    const row = this.db.prepare("SELECT * FROM memory_candidates WHERE id=?").get(id) as unknown as CandidateRow | undefined;
    if (!row) throw new WorkflowError(`no memory candidate ${id}`);
    if (row.status !== "pending") throw new WorkflowError(`candidate ${id} is already ${row.status}`);
    return row;
  }

  pendingDecision(id: number): CandidateRow {
    const row = this.pendingRow(id);
    if (row.target !== "decision") throw new WorkflowError(`candidate ${id} is for ${row.target}, not a decision; apply it with: ${applyWith(row)}`);
    return row;
  }

  closeDecision(id: number, resolution: string) {
    this.close(this.pendingDecision(id), "applied", resolution);
  }

  private close(row: CandidateRow, status: "applied" | "dismissed", resolution: string | null) {
    this.db.prepare("UPDATE memory_candidates SET status=?, resolution=?, resolved_at=? WHERE id=?").run(status, resolution, now(), row.id);
  }

  resolve(id: number, action: "applied" | "dismissed", resolution?: string, skip_repo_check = false) {
    const row = this.pendingRow(id);
    if (action === "applied" && row.target === "decision") throw new WorkflowError(`candidate ${id} is a decision: call record_decision with candidate_id ${id}, which saves the rule and closes it`);
    if (action === "applied" && row.action === "migrate" && row.target === "repo_instruction" && !skip_repo_check) {
      const found = bestMatch(wordSet(row.note), repoStatements(row.project_root), SIMILAR);
      if (!found)
        throw new WorkflowError(`the repo's instruction files do not hold this text yet. Ask the human to add it (and save the file), then resolve again. If they committed it in different words, resolve with skip_repo_check=true.`);
    }
    const text = resolution ? redactSecrets(squash(resolution), redactSettings(row.project_root).redact_extra).text.slice(0, MAX_EVIDENCE) : null;
    this.close(row, action, text);
    return { ok: true, id, status: action, remaining: this.pendingCount(row.project_root) };
  }
}
