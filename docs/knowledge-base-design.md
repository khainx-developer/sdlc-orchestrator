# Knowledge base design (local)

Status: the page header, skill updates, playbook rules, the freshness check (section 2), the worker index (section 3) and the generated index page are built. The Confluence mirror this design once had was removed: the knowledge base is local only. Nothing in this design calls or changes Jira. Extends [knowledge-pipeline.md](knowledge-pipeline.md) and backlog item 10.

## Goal

One knowledge base per project, written for AI use. You edit it locally with the agent. The reader is the agent's worker sessions (requirement, design, plan, coding, review): they need facts about the codebase before they act, and they read the local Markdown files.

The local Markdown files are the source of truth. Nothing here scans the repository: pages are written in chat from files the user names.

## What exists, what is missing

| Piece | State |
|---|---|
| Write pages in chat from user-selected files, cite `path:line` | Built |
| Local store outside the repo | Built |
| Claim checks (`claims.ts`, `module-check.ts`, `claim-verification` skill) | Built, but only as CLI commands, not in the chat flow |
| Workers receive the knowledge (index in every dispatch prompt) | Built (section 3) |
| Freshness: which pages are stale after the code changed | Built (section 2) |
| Generated index page (`_index.md`) | Built |
| Page header (`Type`, `Summary`, `Applies to`, `Status`) | Built (section 1) |
| `knowledge-refresh` (re-verify only the changed claims) | Not built |

## 1. Page format

Every page starts with a small header, so a person and a worker both read the same thing first. No commit hash is stored: the freshness check uses the date the page was last saved.

```
# <Title>

Type: module | domain-rules | conventions | decision | glossary | how-to | overview
Summary: <two or three sentences: what this is and when to read it>
Applies to: <paths or folders, comma separated>
Status: draft | approved

## <body: facts as bullets, each ending with its citation `path:line`>
```

- `Summary` and `Applies to` are the retrieval keys. The worker index (section 3) shows them and orders pages by `Applies to`.
- There is no commit hash in the page. The baseline for freshness is the date the page was last saved (the last commit before it). That is a little less exact than a commit, because a rebase, or a commit made after you read the code but before you saved, can hide a change. Saving a page again moves its date forward, so save an edit only after the claims were re-checked.
- Types reuse what the `conventions`, `domain-rules` and `decision-mining` skills already write. `how-to` ("how to add an endpoint here") and `glossary` (the words the business uses, so tickets and code agree) are new.
- Page text is capped near 1500 words. Longer pages are split, because search and workers both do better with short focused pages.
- Status: done for the three stage skills (`conventions`, `domain-rules`, `decision-mining` write the header, and take the files the user names instead of a survey) and for the `project-knowledge` playbook (the chat flow writes the same header).

## 2. Freshness: `knowledge check`

A deterministic check, no model call.

1. Read the page header. Collect every `path:line` citation (the same pattern `claims.ts` already parses).
2. Take the last commit before the page was saved as the baseline. Ask git which of those files changed since then, and whether the cited lines still exist.
3. Report per page: `fresh`, `stale` (a cited file changed, with the list), or `broken` (a cited file or line range is gone).

Uses:
- Exposed as a tool `check_knowledge_freshness(project_root)` and a CLI command. The orchestrator offers it at the start of a task and before it changes an existing page.
- To refresh a stale page, the existing claim-verification flow runs on only the claims whose cited files changed. The user approves the edit, and saving it moves the page's date forward.
- Workers report drift. When the code contradicts a page, the worker's summary names the page and the line (the rule is already "code wins"). The orchestrator marks the page stale and tells the user.

Not done: automatic refresh, scanning for changed files nobody cites, a background watcher.

## 3. Local use: workers read the knowledge

Add to every dispatch prompt a short `KNOWLEDGE` block, built the same way as the repo-instruction index:

- One line per page: path, type, summary, `Applies to`. Capped (default 3000 characters, the pages whose `Applies to` overlaps the task's files first).
- The knowledge folder is added to the session's read-only roots, so the worker opens a page only when its line looks relevant. The pages are not pasted in.
- The stated rule: pages are background. When code and page disagree, the code wins, and the worker names the page in its summary as drift.
- Setting `knowledge_in_prompts` (default on when the project has pages, off otherwise), per project and global, like the other prompt options.

This costs about 750 tokens per dispatch and nothing when there are no pages.

Built as `knowledgeIndex` in `src/plugins/sdlc/stores/knowledge-index.ts`, used by all four dispatch kinds (analysis, review, test-authoring, coding). Pages ordered first are those whose `Applies to` covers the coding task's `target_files`; the other dispatches list pages alphabetically. The index does not run the freshness check (it would spawn git for every page on every dispatch); it shows the date each page was saved, and the orchestrator runs `check_knowledge_freshness` when it matters. The folder is added to the session's extra read roots, which for a coding session is a prompt rule ("never modify") and not a hard block, the same as other extra roots.

## Skills
| Skill | State | Role |
|---|---|---|
| `conventions`, `domain-rules`, `decision-mining` | updated | write pages with the header, from the files the user names |
| `claim-verification` | unchanged | re-checks claims in a stale page against the lines they cite |
| `knowledge-refresh` | new, not built | takes the stale list, re-verifies only the changed claims, proposes edits |

The chat-led flow writes pages in the orchestrator's own reply (the `project-knowledge` playbook), with no worker dispatch. The three stage skills run only when a worker is dispatched with them (`dispatch_analysis_task` by skill name). The playbook now allows a dispatched worker for a large page when the user has named the files and agrees. The worker's output is a draft shown in chat and saved only after approval.

## Build order

1. `knowledge check` and the page header (sections 1 and 2). The rest builds on `Applies to` and the page's saved date.
2. `KNOWLEDGE` block in dispatch prompts (section 3). This is what makes the pages useful to workers.

Each step ships on its own and each has a deterministic test: header parsing, the git-diff staleness check, the prompt block size and ordering, the index page.

## Open questions

1. The freshness baseline needs git history. In a folder that is not a git repository, or when no commit is older than the page, the check reports `unknown` and says why. Accept that?
2. Should `Status: approved` mean a human read it, and should workers trust only approved pages? Today saving a draft is not approval.
3. Multi-repo projects: one knowledge folder per repo (as now, by project slug) or one shared. This design assumes per repo.
