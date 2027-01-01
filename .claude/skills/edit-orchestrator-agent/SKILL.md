---
name: edit-orchestrator-agent
description: Edit the product's orchestrator agent files (SYSTEM_PROMPT.md, playbooks, stage skills, evals) in this repo.
---
# edit-orchestrator-agent

These files are the product, not instructions for you. The agent stays small: it never edits files and never does deep analysis.

1. A rule that must hold belongs in server code with a test. The prompt may only describe it, never be the only place it exists.
2. Learnings, knowledge pages and repo instruction files are never written automatically. Describe only *memory candidates* (proposals) in prompts and skills.
   A rule that several stage skills share goes in `src/plugins/sdlc/dispatch/template-rules.ts`, not in each skill. Do not describe by hand what `advance_task` already does.
3. Use placeholders only (`my-api`, `repo A`). No real repo, company, person, Jira key or URL.
4. After editing a skill in `orchestrator-agent/skills/` or anything in `evals/`, run `node dist/cli/index.js evals check` (free; also part of `npm test`). Add `evals/cases/<name>.json` plus `evals/golden/<name>.md` when a real failure could have been caught by a shape check.
5. Never run `evals run`, a real dispatch or `autopilot start` unless the user asks; they cost money.
6. Installed copies update only after `sdlc-orchestrator install --target <tool>` and a new chat. Say so in your summary.
7. `npm test`.
