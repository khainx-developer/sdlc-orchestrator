# Learnings: how the orchestrator's memory works

Learnings are short, durable notes that outlive any single task and are fed back into every later task on the same repo. They are the orchestrator's only long-term memory beyond task history.

Part of the [documentation](../README.md#documentation). This page is the practical guide; the reasoning behind it is under Decisions in [architecture.md](architecture.md#decisions-and-when-to-revisit-them).

## What belongs in learnings (and what doesn't)

Only knowledge with **no natural home in the repo**:

| Kind | Example note |
|---|---|
| Ticketing-system quirks | `PROJ tickets never fill Acceptance Criteria` |
| Cross-repo process habits | `This team always squash-merges` |
| How requests get phrased | `"the dashboard" is ambiguous for this team: ask which one` |

Everything else has a better place:

| Knowledge | Goes to | Why |
|---|---|---|
| A routing rule (which stages, gates, retries) | `policy.json` (`update_policy`) | Enforced by code, not by a model reading a note |
| A fact about the codebase (structure, conventions, deprecated modules, flaky tests) | The repo's own `.github/agents`, `.github/skills` or `CLAUDE.md` | Committed, team-visible, read by coding sessions |
| Data about one task (artifacts, edge cases) | SQLite (`workflow.db`) | Searchable per task; see `search_precedent` |

**Calibration bar:** a note earns its place only if it would matter to the next several tasks on that repo. Not every one-off observation.

## Where it lives

In the orchestrator's data dir (`~/.ai-sdlc-orchestrator`, override with `SDLC_DATA_DIR`):

```
learnings/
  projecta-3f9a1c.md    one file per repo
  _global.md            notes that apply to every repo
```

- The repo file name is `projects.<root>.slug` from `config.json` if you set one, otherwise `<folder name>-<6-char hash of the path>`. The hash keeps two repos both named `api` apart. Set a `slug` to keep notes when you move a repo.
- Files are plain markdown. Each note is one line:

```
- [2026-11-15 · task_ab12cd34] PROJ tickets never fill Acceptance Criteria
```

  Date, optional source task, then the note. You can edit the files by hand. Keep the `- [` prefix, because that is how notes are counted.
- **Cap: 20 notes per file.** The file is injected into every dispatch, so it has to stay small. At the cap, writing is refused until you retire a note.
- **Sharing with a team:** set `shared_dir` in `config.json` to a folder the team keeps in git (each person clones it). `learnings/` and `policy.json` then live there; tasks, documents and dispatches stay private. Give every shared repo a `projects.<root>.slug`, because the default slug includes a hash of the local path, which differs on each machine. A relative `shared_dir` is taken from the data dir. Sync is plain git (pull, commit, push); the orchestrator never runs it.
- `learnings/` is included in the daily backup (`backups/learnings-<date>/`, newest 14 kept).

## How notes get written

Three ways only:

1. **You tell the orchestrator to remember something.** "Remember that this team always squash-merges." It calls `write_learning` (without `project_root` if it applies to every repo).
2. **`edge-case-review`.** You run it periodically. It groups logged edge cases, and for each recurring pattern (3 or more) proposes exactly one of: a policy patch, a suggested repo-instruction addition, or a learning. You approve each one.
3. **A memory candidate you approve** (next section).

**Never automatically from a dispatched session, a ticket or a repo file.** Those can contain text planted by someone else, and a note is injected into every future dispatch. If a dispatched session discovers a codebase fact that isn't written down anywhere, it lists it under **Suggested repo-instruction additions** in its artifact. The orchestrator shows you that, and you commit it to the repo yourself.

## Memory candidates: how the agent proposes what to remember

Learnings are one of three places a durable fact can live. Listed from most shared to least:

| Layer | Shared? | Precedence on a conflict |
|---|---|---|
| The repo's instruction files (`CLAUDE.md`, `AGENTS.md`, `.github/*`, `.claude/*`, `.cursor/rules`) | Yes: committed, the whole team reads it | Lowest: your own notes override it |
| Knowledge pages | No: local to your machine | Highest |
| Learnings | No (unless you set `shared_dir`) | Second |

The two local layers are your own customisations (how to run tests, which tools and paths, local habits), so on a conflict they win over the repo's files, in the orchestrator's choices and in every dispatched session. A page that only describes the code still loses to the code. The order above is the sharing order: it decides duplicates and migration, not who is right.

The two local layers help your own development. When you want to share something, it moves up into the repo. While it works, the agent watches for three kinds of thing that would save time next time:

| Kind | Example |
|---|---|
| A gap | A worker had to guess a convention that is written nowhere, or a knowledge page disagreed with the code |
| Something missing | The agent had to ask you for information a ticket should have held, and will have to ask again |
| A decision | You answered an open question, or the agent decided by judgment, and the same answer should be the default from now on |

For each one the agent calls `record_memory_candidate`. This only parks a proposal; nothing is written or removed anywhere. There are three kinds of suggestion:

| Kind | Meaning | Example |
|---|---|---|
| add | New content, aimed at one target | "Integration tests need the docker stack" -> repo instructions |
| remove | A duplicate: a stronger layer (or an earlier copy) already holds the statement | A learning that `CLAUDE.md` now says too |
| migrate | Move content up so it can be shared | A learning that is really a code fact -> repo instructions |

An add has one of three targets:

| Target | Meaning | When you save it |
|---|---|---|
| `repo_instruction` | A rule or fact coding sessions must follow in this repo | The agent prints the text; you commit it to the repo's own instruction files. The orchestrator never writes into your repo |
| `knowledge` | A description of the code (module, domain rule, decision) | The agent drafts a page in chat; after your approval it saves it with `write_knowledge_document` |
| `learning` | A team, ticket or process habit with no home in the repo | The agent calls `write_learning` |

A routing rule (stages, gates, retries) is none of these: it goes to `policy.json` through `update_policy`.

**Finding duplicates.** `find_memory_overlaps` compares the three layers by word overlap (no model call) and lists each weaker copy next to the stronger one it repeats: learnings and knowledge bullets against the repo files, learnings against knowledge, and repeats inside one layer. It is a heuristic, so the agent reads both sides before it proposes a removal. The agent runs it at the end of a task and when you ask it to tidy up, and `edge-case-review` runs it too.

**Migrating.** The original stays until the new copy exists. For a move into the repo the agent prints the text and where it belongs; after you commit it, the agent removes the learning or the page statement. The server will not close a migration into the repo until the instruction files really hold the text (if you reworded it on commit, the agent passes `skip_repo_check`).

**Review.** When a task reaches `done`, and at `resume` when `get_review_signal` shows `pending_candidates`, the agent lists the pending candidates, grouped by target, one line and its evidence each. You save, edit then save, or skip each one. Skipping is remembered, so the same idea is not proposed again.

**What the server enforces** (not the prompt):

- Text is secret-redacted and capped (600 characters, one short statement).
- A repeat of a pending, saved or skipped candidate is refused. A learning that already exists is refused. An add that the repo's instruction files already say is refused, with the file and line.
- Remove and migrate need a `source_ref` and evidence. A migration must go to a stronger layer (learning to knowledge to repo).
- A near match (60% word overlap with a pending candidate or an existing learning) is recorded but reported as `similar`, so the agent can suggest merging.
- At most 30 candidates pending per repo; past that the agent must ask you to review first.
- Recording never applies anything. Ticket, worker and repo text can become a candidate you review, but never a note on their own.
- Candidates live in `workflow.db` and outlive the task they came from.

`edge-case-review` also lists the pending candidates and folds them in with the recurring edge-case patterns, so one review covers both.

## How notes get read

| When | Who reads | How |
|---|---|---|
| Intake (`jira-intake`, `triage-task`) | The orchestrator | `read_learnings(project_root)`. Ticketing quirks and phrasing habits change how it reads a ticket and scores `requirement_clarity` |
| Every analysis dispatch (requirement, design, plan, breakdown) | The dispatch server | Injected into the worker prompt as a LEARNINGS block |
| Every coding dispatch | The dispatch server | Same injection |

The dispatch server reads the files itself, so the orchestrator never pastes notes into `instructions` and can't forget to. The repo file and `_global.md` are both included.

Analysis sessions also get the repo's own instruction files (`CLAUDE.md`, `AGENTS.md`, `agent.md`, `.github/AGENTS.md`, `.github/copilot-instructions.md`, `.cursor/rules`) injected as context only, plus an index (name, description, and `applyTo` scope) of `.github/instructions`, `.github/agents`, `.github/skills`, `.claude/skills` and `.claude/rules`. For Copilot, Claude and Cursor sessions in a single repo nothing is injected: those CLIs load the repo's instructions, rules, agents and skills their own way. Other platforms and workspace sessions (child repos) get the injection. Their directives to edit or run things are ignored there. Coding sessions read those files natively.

## Tools

On the `workflow-state` server:

| Tool | Purpose |
|---|---|
| `read_learnings(project_root)` | Repo notes plus global notes, and the file path |
| `write_learning(note, project_root?, source_task_id?)` | Append a dated note. Duplicates are ignored. Refused at the cap |
| `remove_learning(index, project_root?)` | Retire a note by its 1-based position in `read_learnings` |

## Keeping notes healthy

Notes go stale (a team changes its process, a ticket template gets fixed). Each note carries a date and source task so you can judge age. `edge-case-review` also reviews existing notes and proposes `remove_learning` for outdated ones, starting with the oldest when a file is at the cap. A stale note that is wrongly injected is worse than no note.

## Example

1. Over several Jira tasks, the orchestrator records an edge case each time a requirement arrives with no Acceptance Criteria and it has to ask the human.
2. You run `edge-case-review`. It finds 4 matching cases, sees this isn't a routing rule or a codebase fact, and proposes: `PROJ tickets never fill Acceptance Criteria`.
3. You approve. `write_learning` appends the note to the repo's file.
4. Next task: at intake the orchestrator reads the note, scores `requirement_clarity: low` and routes through the full requirement stage. The requirement-analysis worker sees the same note in its prompt and asks for acceptance criteria instead of assuming them.

## What this deliberately does not do

- **No search or embeddings.** The files are small and read whole. Real retrieval is revisited only if keyword search demonstrably misses similar past cases (see `list_zero_hit_searches`).
- **No codemap or code index.** An index goes stale as code changes. Structural overviews belong in the repo's own instruction files. Revisit only if analysis sessions spend most of their time locating code (check `duration_ms` in `dispatches/<id>/meta.json`).
- **Not team-shared.** Learnings live in a per-machine data dir. If several people share one orchestrator setup, revisit this (see [architecture.md](architecture.md#decisions-and-when-to-revisit-them)).
