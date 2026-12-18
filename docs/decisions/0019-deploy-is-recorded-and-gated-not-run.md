# 0019 A deploy is recorded and gated, not run

Status: Accepted

## Context

Shipping stopped at the PR. A deploy needs a human decision for production and a record of what ran at which commit, but this tool holds no credential and must not become a deploy system.

## Decision

1. The option `deploy` (needs `ci_gate` and `deploy_workflow`) records a deploy of a done task, for one environment and one merge commit, in the table `deployments`. The agent triggers the repo's own pipeline through the GitHub server; the server calls nothing.
2. Only the last environment in `deploy_environments` needs the human's approval. An earlier one starts without it, but still needs CI passed or waived and the environment before it verified for the same commit.
3. A pass is "every configured smoke check passed". No smoke checks, or none reported, is `unverified` and never unlocks the next environment. A failed deploy returns a rollback proposal that the human approves like any deploy.
4. Autonomous mode never proposes, approves or records a deploy. The rules are in `src/plugins/sdlc/workflow/deploy.ts`.

## Why

- Report-then-decide matches the CI gate: the server holds the rules and the record, the pipeline holds the credentials.
- Decision 39 of the lifecycle design asked for an approval on every deploy. The owner answered that only production needs one, and that only GitHub Actions repos take part for now.

## Revisit when

- A repo needs another CI system: it needs a trigger and a result source first.
- An earlier environment should ask for approval too. Add a setting; never relax it in an autonomous run.
