/**
 * Memory candidates: suggestions the orchestrator makes about what to remember, parked until the human decides (save or skip).
 *
 * There are three places a fact can live, strongest first:
 *   repo_instruction  the repo's own instruction files: committed, shared with the team. The human commits it; this server never writes a repo.
 *   knowledge         a page in the local knowledge store: a description of the code. Local, not shared.
 *   learning          a note in learnings/*.md about the team, tickets or process. Local, not shared.
 * Local layers help one person's development; a fact moves up to the repo when the human wants to share it.
 *
 * Three kinds of suggestion (`action`):
 *   add      new content, aimed at one place
 *   remove   a duplicate: the same statement is already held by a stronger layer (or earlier in the same one)
 *   migrate  move content up to a stronger layer (learning or knowledge -> repo, learning -> knowledge) so it can be shared
 *
 * A candidate is only a proposal. Recording one writes nothing. The server keeps this honest: text is redacted and capped, repeats are
 * refused (also after a skip), an `add` that the repo's instructions already say is refused, a migration to the repo cannot be closed
 * until the repo's files actually hold the text, and the pending list has a cap.
 */
import { normRoot } from "../shared/paths.js";
import { redactSecrets } from "../config/redact.js";
import { redactSettings } from "../config/config.js";
import { listNotes } from "../stores/learnings.js";
import { WorkflowError } from "./errors.js";
import { DUPLICATE, RANK, SIMILAR, bestMatch, repoStatements, sim, wordSet, type Layer } from "./overlaps.js";
import type { Workflow } from "./service.js";

export const CANDIDATE_TARGETS = ["repo_instruction", "knowledge", "learning"] as const satisfies readonly Layer[];
export type CandidateTarget = (typeof CANDIDATE_TARGETS)[number];
export const CANDIDATE_ACTIONS = ["add", "remove", "migrate"] as const;
export type CandidateAction = (typeof CANDIDATE_ACTIONS)[number];
export type CandidateStatus = "pending" | "applied" | "dismissed";

/** Pending candidates per repo. At the cap the agent has to ask the human to review before it can propose more. */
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
  source_layer: CandidateTarget | null;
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

/** How to remove the original of a learning or page once the human agreed. */
const REMOVE_SOURCE: Record<CandidateTarget, string> = {
  learning: "read_learnings again (positions shift), find the note, then remove_learning(index)",
  knowledge: "read_knowledge_document, show the page without that statement, and after approval write_knowledge_document with overwrite=true",
  repo_instruction: "none: show the exact lines to delete and let the human edit the repo",
};

/** Where an approved candidate is applied. Shown with every listed candidate so the agent never has to guess. */
function applyWith(r: Pick<CandidateRow, "action" | "target" | "source_layer">): string {
  if (r.action === "remove") return `remove from ${r.target}: ${REMOVE_SOURCE[r.target]}`;
  const write: Record<CandidateTarget, string> = {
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
    if (!migrate) return; // a read-only connection cannot alter the table
    // databases created before candidates had kinds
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
    let sourceLayer: CandidateTarget | null = null;
    const sourceRef = input.source_ref ? squash(input.source_ref).slice(0, 300) : null;
    if (action === "add") {
      if (input.source_layer || sourceRef) throw new WorkflowError("source_layer and source_ref are only for remove and migrate");
    } else {
      if (!sourceRef) throw new WorkflowError(`${action} needs source_ref: the learning note's text, or the page or file path with a line (knowledge/orders.md:12, CLAUDE.md:30)`);
      if (action === "remove") {
        sourceLayer = target; // `target` is the layer the item is removed from
        if (input.source_layer && input.source_layer !== target) throw new WorkflowError("for remove, target is the layer the item lives in; omit source_layer");
      } else {
        if (!(CANDIDATE_TARGETS as readonly string[]).includes(input.source_layer ?? "")) throw new WorkflowError(`migrate needs source_layer (${CANDIDATE_TARGETS.join(", ")}): where the content lives now`);
        sourceLayer = input.source_layer as CandidateTarget;
        if (RANK[target] <= RANK[sourceLayer]) throw new WorkflowError(`migrate moves content to a stronger layer (learning -> knowledge -> repo_instruction); ${sourceLayer} -> ${target} is not`);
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
    // the same proposal twice: an add is the same by its text, a remove or migrate by the thing it moves
    const same = (r: CandidateRow) => r.action === action && r.target === target
      && (action === "add" ? squash(r.note).toLowerCase() === note.toLowerCase() : r.source_ref === sourceRef && r.source_layer === sourceLayer);
    const repeat = sameProject.find(same);
    if (repeat) return { ok: true, duplicate: true, id: repeat.id, status: repeat.status, message: `already ${repeat.status === "pending" ? "pending" : repeat.status + " earlier"}; not recorded again` };

    if (action === "add") {
      if (target === "learning") {
        const have = [...listNotes(input.project_root), ...listNotes()].find((n) => noteText(n).toLowerCase() === note.toLowerCase());
        if (have) return { ok: true, duplicate: true, message: "this learning already exists; not recorded" };
      }
      // the strongest layer already says it: nothing to save below it
      const inRepo = bestMatch(wordSet(note), repoStatements(input.project_root), DUPLICATE);
      if (inRepo && target !== "repo_instruction")
        return { ok: true, duplicate: true, message: `the repo's instructions already say this (${inRepo.statement.ref}: "${inRepo.statement.text.slice(0, 120)}"); not recorded. If the repo's wording is wrong, propose a change to that file instead.` };
      if (inRepo) return { ok: true, duplicate: true, message: `already in the repo's instructions at ${inRepo.statement.ref}; not recorded` };
    }
    const pending = sameProject.filter((r) => r.status === "pending");
    if (pending.length >= MAX_PENDING)
      throw new WorkflowError(`${pending.length} candidates are already pending for this repo (cap ${MAX_PENDING}); ask the human to review them (list_memory_candidates) before proposing more`);

    // near-matches are reported, not refused: the agent decides whether the new one adds anything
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

  /** How many are waiting for a decision. Cheap: used by get_review_signal so the agent can mention them at intake and resume. */
  pendingCount(project_root: string): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM memory_candidates WHERE project_root=? AND status='pending'").get(normRoot(project_root)) as any).n as number;
  }

  /**
   * Close one candidate after the human decided. Resolving never applies anything: the orchestrator calls the write tool itself.
   * One guard: a migration into the repo's instruction files is only closed as applied when those files now hold the text, so the
   * original is never removed before the shared copy exists. `skip_repo_check` is for when the human reworded it on commit.
   */
  resolve(id: number, action: "applied" | "dismissed", resolution?: string, skip_repo_check = false) {
    const row = this.db.prepare("SELECT * FROM memory_candidates WHERE id=?").get(id) as unknown as CandidateRow | undefined;
    if (!row) throw new WorkflowError(`no memory candidate ${id}`);
    if (row.status !== "pending") throw new WorkflowError(`candidate ${id} is already ${row.status}`);
    if (action === "applied" && row.action === "migrate" && row.target === "repo_instruction" && !skip_repo_check) {
      const found = bestMatch(wordSet(row.note), repoStatements(row.project_root), SIMILAR);
      if (!found)
        throw new WorkflowError(`the repo's instruction files do not hold this text yet. Ask the human to add it (and save the file), then resolve again. If they committed it in different words, resolve with skip_repo_check=true.`);
    }
    const text = resolution ? redactSecrets(squash(resolution), redactSettings(row.project_root).redact_extra).text.slice(0, MAX_EVIDENCE) : null;
    this.db.prepare("UPDATE memory_candidates SET status=?, resolution=?, resolved_at=? WHERE id=?").run(action, text, now(), id);
    return { ok: true, id, status: action, remaining: this.pendingCount(row.project_root) };
  }
}
