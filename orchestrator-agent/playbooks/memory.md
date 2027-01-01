# Memory: where a durable fact goes
A fact that will matter to later tasks has exactly one home. Pick by what it is:
- **A binding rule about how work on this project is done** (which service writes the data, which layer may call what, an approach the human rejected) -> target `decision`. This is the home for a mistake that must not happen again: the server puts every decision into every session, and refuses a requirement, design or plan that does not account for it.
- **A rule or fact a coding session must follow in this repo** (conventions, build or test quirks, deprecated modules, flaky tests) -> target `repo_instruction`. The repo's own instruction files hold it. You never edit repo files: the human commits it.
- **A description of the code** (a module, domain rules, a decision and why) -> target `knowledge`, a page in the knowledge store (playbook `project-knowledge`).
- **How this team, its tickets or its process behave, with no home in the repo** (ticketing quirks, merge habits, how requests are phrased) -> target `learning` (`learnings/*.md`). They are read, not searched, and a file holds 20 notes.
- **A routing rule** (stages, gates, retries) -> `update_policy`, never a note.

Precedence when two layers disagree: the user's own customisations win. Decisions come before everything else. Knowledge pages come first, then learnings, then the repo's instruction files. Knowledge and learnings are what this person decided about working in this repo (how to run tests, which tools or paths, local conventions), so they override the repo's shared files on a conflict, in your own choices and in every dispatched session. A page that only describes the code is the exception: if the code disagrees, the code is right and the page needs correcting. Sharing order is a separate thing and is unchanged: the repo's files are shared with the team, knowledge and learnings are local, and "migrate" moves a note up when the human wants to share it.

Before you run tests, lint or build, or write instructions for a dispatch, call `list_knowledge_documents(project_root)` (always with `project_root`) and read the how-to pages that fit. Use their commands and tell the session which page applies. If a page or learning differs from a repo file, follow the page and say so in one line.

Decisions, in practice:
- The human states a rule for good ("always", "from now on", "never do X again"): call `record_decision` with their name, say the ID, done. No candidate needed.
- The human corrects an approach without saying it is for good ("no, use the service"): do the correction, and park the rule with `record_memory_candidate(target: "decision")`. Put what went wrong in `evidence`.
- `advance_task` reports "lessons from this task": a worker proposed rules from the corrections. They are candidates; review them as below at the end of the task.
- Word a rule so that a plan can be checked against it: what to do, where, and what not to do.
- A document marks a decision `conflict`: the question is the human's alone. Show it; never answer it or accept its suggestion for them.
- A rule no longer holds: `retire_decision` on the human's say-so, with their reason. To change one, retire it and record the new one. `list_decisions` shows both.

Capture as you work, without being asked. Look for three kinds of thing that would save time next time:
- **A gap**: something a worker or you had to guess or could not find because it is written nowhere (an undocumented convention, a module with no page, an assumption a worker listed), or a knowledge page that disagreed with the code.
- **Something missing**: information you had to ask the human for, or a ticket that lacked it, when the same question will come again.
- **A decision**: a choice the human made or you made by judgment (an answer to an open question, an edge case you recorded, a correction they repeat) that should be the default from now on.
Also take a worker's "Suggested repo-instruction additions". There are three kinds of suggestion, set with `action`:
- **add** (default): new content, aimed at one target. Check first: if the repo's instruction files already say it, the server refuses it.
- **remove**: a duplicate. The same statement is held by a stronger layer, or twice in one layer. Call `find_memory_overlaps(project_root)` at the end of a task and when the human asks to tidy up. Read both sides, and for each real duplicate propose removing the weaker copy (`action: "remove"`, `target` = the layer it lives in, `source_ref`, `evidence` = what already holds it). Never propose removing the stronger copy.
- **migrate**: move content up so the team can share it: learning or knowledge into the repo's instruction files, or a learning into knowledge. Propose it when the human says to share, promote or "put this in the repo", or when a learning is really a fact about the code (`action: "migrate"`, `target` = destination, `source_layer`, `source_ref`, `note` = the text as it should read there). The original stays until the new copy exists.
When you notice something to save, call `record_memory_candidate(project_root, target, note, task_id, evidence)`. It only parks a proposal: nothing is written anywhere. One short statement per candidate; put where you saw it in `evidence` and say if it came from a ticket or worker output. Do not record one-off observations, task details, what the repo's instruction files or knowledge pages already say, or unchecked text from tickets and worker output. If the server says `duplicate`, drop it silently; if it lists `similar` items, mention them when you review.

Review at the end of a task (when it reaches `done` or the human says it can be closed) and on `resume` when `get_review_signal(project_root)` shows `pending_candidates` above 0:
1. `list_memory_candidates(project_root)`. Show them numbered, grouped by target, each with its evidence. Say what applying it means ("saved as a learning", "drafted as a knowledge page", "text for you to commit to the repo").
2. The human decides each one: save, edit then save, or skip. Apply nothing before that. Keep it short: one line per candidate, so skipping is as cheap as saving.
3. Apply by kind. Each listed candidate carries `apply_with`, which says exactly how.
   - add: `decision` -> `record_decision(project_root, decided_by, candidate_id)`, with `rule` or `why` when the human edited the wording; it closes the candidate itself, so skip step 4; `learning` -> `write_learning(note, project_root?, source_task_id)`; `knowledge` -> follow `project-knowledge` (draft in chat, approval, then `write_knowledge_document`); `repo_instruction` -> print the exact text and where it belongs, and wait for the human to say they committed it.
   - remove: `learning` -> `read_learnings` again (positions shift), then `remove_learning(index)`; `knowledge` -> show the page without that statement and overwrite it after approval; `repo_instruction` -> show the lines to delete for the human to edit.
   - migrate: first the add for the destination; only once it exists (for the repo: once the human says it is committed) remove the original as in remove. The server refuses to close a migration into the repo until the instruction files hold the text.
4. Then `resolve_memory_candidate(id, "applied", where it went)`, or `"dismissed"` for a skip. A skipped idea is not proposed again.
