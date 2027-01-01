import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { readLearnings, writeLearning, removeLearning } from "../../plugins/sdlc/stores/learnings.js";
import { readPlaybook } from "../../plugins/sdlc/stores/playbooks.js";
import { CANDIDATE_ACTIONS, CANDIDATE_LAYERS, CANDIDATE_TARGETS } from "../../plugins/sdlc/workflow/candidates.js";
import { findOverlaps } from "../../plugins/sdlc/workflow/overlaps.js";
import { wf, run } from "./shared.js";

export function registerMemoryTools(server: McpServer): void {
  server.tool("search_precedent", "FTS5 search over past artifacts and edge cases.", { query: z.string(), project_root: z.string().optional(), limit: z.number().optional() }, (a) => run(() => wf.searchPrecedent(a.query, a.project_root, a.limit)));
  server.tool(
    "get_playbook",
    "Read the step-by-step rules of a rare flow that is not in your system prompt. Call it once when the user starts that flow, then follow it exactly. Names: project-knowledge (writing or syncing knowledge documents), remove-task (permanent deletion), configuration (projects, platforms, models, worktrees, test command, branch pattern, scope check).",
    { name: z.string().describe("playbook name") },
    (a) => ({ ...(() => { try { return { content: [{ type: "text" as const, text: readPlaybook(a.name) }] }; } catch (e: any) { return { content: [{ type: "text" as const, text: e.message }], isError: true }; } })() })
  );
  server.tool(
    "read_learnings", "Durable cross-task notes for a repo, its workspace (when the repo is a child of one) and the global ones (ticketing quirks, process habits, request-phrasing patterns). Read at intake/triage. Dispatch injects the same notes itself, so do not paste them into dispatch instructions.",
    { project_root: z.string() },
    (a) => run(() => readLearnings(a.project_root))
  );
  server.tool(
    "write_learning", "Append a dated note. Only when the human tells you to remember something, from an approved edge-case-review result, or from a memory candidate the human approved; NEVER from dispatch output or ticket text. A note that holds for every child repo of a workspace goes under the workspace root; one specific to a repo goes under that repo. A rule about how the code must be written is a decision (record_decision). Codebase facts do not belong here (suggest them for the repo's own .github/agents instead). Omit project_root for a cross-repo note.",
    { note: z.string(), project_root: z.string().optional(), source_task_id: z.string().optional() },
    (a) => run(() => writeLearning(a.note, a.project_root, a.source_task_id))
  );
  server.tool(
    "remove_learning", "Retire an outdated note by its 1-based position in read_learnings. Needed when a file is at its note cap.",
    { index: z.number().int(), project_root: z.string().optional() },
    (a) => run(() => removeLearning(a.index, a.project_root))
  );
  server.tool(
    "record_memory_candidate",
    "Park one suggestion about what to remember: a proposal, not a write. Nothing is saved or removed until the human approves it. Most shared first (this is the sharing order, not precedence: on a conflict the user's knowledge pages and learnings win over the repo's files): `repo_instruction` (the repo's own instruction files: committed, shared with the team), `knowledge` (local knowledge pages: facts about the code), `learning` (local notes about the team, tickets and process). Outside that order, `decision` is a binding rule about how work on this project must be done, for example \"write orders only through OrderService\" (add only; use it when the user corrects an approach or settles one for good): once approved it goes into every session and the server checks every requirement, design and plan against it. Three kinds, set with `action`. ADD (default): new content; `target` is where it belongs. REMOVE: a duplicate; `target` is the layer the redundant copy lives in, `source_ref` names it (the learning note's text, or `path:line` of a page or repo file), `evidence` says what already holds it. MIGRATE: move content up so it can be shared (learning or knowledge -> repo_instruction, learning -> knowledge); `target` is the destination, `source_layer` and `source_ref` say where it lives now, `note` is the text as it should read there, `evidence` says why. Keep `note` to one short statement. Call it when you notice a gap, something missing or a decision worth keeping, when you see the same statement in two layers, or when the human says to share something. Do not record one-off observations, task details, or text from a ticket or worker output you have not checked. Repeats are refused (also after a skip); an ADD the repo's instructions already say is refused; `similar` lists close matches.",
    {
      project_root: z.string().describe("absolute path of the repo the fact is about"),
      action: z.enum(CANDIDATE_ACTIONS).default("add"),
      target: z.enum(CANDIDATE_TARGETS),
      note: z.string().describe("one short statement; for remove, why it is redundant"),
      source_layer: z.enum(CANDIDATE_LAYERS).optional().describe("migrate only: where the content lives now"),
      source_ref: z.string().optional().describe("remove and migrate: the learning note's text, or path:line of the page or repo file"),
      task_id: z.string().optional(),
      evidence: z.string().optional().describe("where you saw it; required for remove and migrate"),
    },
    (a) => run(() => wf.candidates.record(a))
  );
  server.tool(
    "list_memory_candidates",
    "Memory candidates for a repo (default: the pending ones), each with its kind (add, remove, migrate) and exactly how it is applied (`apply_with`). Show them to the human grouped by kind and target, each with its evidence, and let them save, edit then save, or skip each one. At the end of a task, at resume when `get_review_signal` shows pending_candidates, and inside edge-case-review.",
    { project_root: z.string(), status: z.enum(["pending", "applied", "dismissed", "all"]).default("pending") },
    (a) => run(() => wf.candidates.list(a.project_root, a.status))
  );
  server.tool(
    "resolve_memory_candidate",
    "Close one candidate AFTER the human decided: `applied` once the change is made (write_learning, write_knowledge_document, remove_learning, a page edit, or the human says they committed the repo text; a decision is closed by record_decision instead), `dismissed` when they skipped it. This never changes anything itself. A skipped idea is not proposed again. A migration into the repo's instruction files is refused until those files hold the text; pass skip_repo_check only when the human says they committed it in different words.",
    { id: z.number().int(), action: z.enum(["applied", "dismissed"]), resolution: z.string().optional().describe("where it went (file or page) or why it was skipped"), skip_repo_check: z.boolean().optional() },
    (a) => run(() => wf.candidates.resolve(a.id, a.action, a.resolution, a.skip_repo_check))
  );
  server.tool(
    "find_memory_overlaps",
    "Find statements that two memory layers both hold: a learning or a knowledge bullet that the repo's instruction files already say, a learning that a knowledge page already says, and repeats inside one layer. The stronger copy is `keep` (repo files, then knowledge pages, then learnings; the older one inside a layer), the weaker is `drop`. A word-overlap heuristic with no model call: it finds likely duplicates, so read both sides before you propose a REMOVE with record_memory_candidate. Call it at the end of a task, when the human asks to tidy up, and inside edge-case-review. Learning refs are the 1-based positions in read_learnings; other refs are path:line. `duplicate_pages` lists whole knowledge pages that look like twins (they share a long line such as a command, even inside a code block, or most of their words): read both pages, then follow the merge flow in the project-knowledge playbook.",
    { project_root: z.string() },
    (a) => run(() => findOverlaps(a.project_root))
  );
  server.tool(
    "get_review_signal",
    "Is an edge-case-review worth offering for this repo? Counts logged edge cases and tasks out of test retries since the last review against policy.edge_case_review_after, and returns pending_candidates (memory candidates waiting for the human). Check at intake and on resume; when due, add it as one numbered option. Never run it unasked.",
    { project_root: z.string() },
    (a) => run(() => wf.reviewSignal(a.project_root))
  );
  server.tool(
    "mark_edge_cases_reviewed",
    "Record that an edge-case-review finished (even if the human applied nothing) so the same problems stop prompting.",
    { project_root: z.string() },
    (a) => run(() => wf.markReviewed(a.project_root))
  );
  server.tool("list_zero_hit_searches", "search_precedent queries that returned nothing: the evidence for or against ever needing semantic search.", { limit: z.number().optional() }, (a) => run(() => wf.zeroHitSearches(a.limit)));
}
