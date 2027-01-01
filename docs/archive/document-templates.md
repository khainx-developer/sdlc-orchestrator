# Document templates (proposal)

> Archived on 2027-01-01 and no longer updated. See [README.md](README.md) for the page that replaced it.

Status: **proposal, nothing built.** Templates for the documents the team keeps in Confluence and the orchestrator pulls, reads and drafts locally. Part of [lifecycle-design.md](lifecycle-design.md).

Rules for every template:

- Plain content only: headings, paragraphs, lists, tables, code blocks. No macros, so the page syncs safely in both directions.
- Section headings are fixed. The orchestrator finds sections by heading, so do not rename them.
- A metadata table sits at the top. It is the only structured part.
- Write for a reader who has not seen the ticket.
- Keep each page short. Link to other pages instead of copying.

## Page layout in the space

```
<Space>
  Architecture                      (parent page, the sync root per repo)
    <repo name>
      ADS - <system or feature>     one page per ADS
      ADR                           (list page)
        ADR-0001 <title>
        ADR-0002 <title>
```

The parent page of `<repo name>` is set per repo in config (page id). Only its tree is synced.

Naming: ADRs are numbered per repo and never reused. A superseded ADR stays, with its status changed.

## ADS: architecture design spec

Title: `ADS - <system or feature>`

```markdown
| Field | Value |
|---|---|
| Status | Draft / In review / Approved / Superseded |
| Owner | name |
| Repo | repo name |
| Jira project | key |
| Related ADRs | ADR-0003, ADR-0007 |
| Supersedes | page title, or none |

## 1. Context and problem
What exists today, what is wrong or missing, who is affected. Three to ten sentences.

## 2. Goals and non-goals
Goals:
- ...
Non-goals:
- ...

## 3. Requirements
### Functional
- F1. ...
### Non-functional
| Id | Quality | Target |
|---|---|---|
| N1 | Latency | p95 under 300 ms |

## 4. Proposed design
### Overview
Short description and a diagram (a Mermaid or image link).
### Components
| Component | Responsibility | Owner repo |
|---|---|---|
### Data and contracts
Tables, events, API shapes (link to the spec, do not paste it all).
### Key flows
Numbered steps for the two or three flows that matter.

## 5. Alternatives considered
| Option | Why not |
|---|---|
(One row per rejected option. Link to the ADR when there is one.)

## 6. Risks and open questions
| Id | Risk or question | Owner | Status |
|---|---|---|---|

## 7. Rollout and compatibility
Migration, feature flags, backwards compatibility, rollback idea.

## 8. Work breakdown
Candidate stories. One line each: title, repo, depends on.
This section is what `doc-to-tickets` reads first. A person edits it before any ticket is created.

## 9. Test approach
What must be proven, at which level: unit, API or e2e smoke.
| Criterion | Level | Test |
|---|---|---|
Unit tests cover behaviour. API tests cover contracts and integrations. e2e smoke covers only critical journeys.
```

## ADR: architecture decision record

Title: `ADR-<number> <short decision title>`

```markdown
| Field | Value |
|---|---|
| Status | Proposed / Accepted / Rejected / Deprecated / Superseded by ADR-xxxx |
| Date | YYYY-MM-DD |
| Deciders | names |
| Repo | repo name |
| Related | ADS page title, other ADRs |

## Context
The forces at play: the problem, constraints, what we know. Facts, not opinions.

## Decision
One clear statement: "We will ...".

## Options considered
| Option | Pros | Cons |
|---|---|---|

## Consequences
Good:
- ...
Bad or costly:
- ...
Follow-ups:
- ... (these may become stories)

## Revisit when
The condition that should reopen this decision.
```

## Jira story (what the orchestrator creates)

Only three content fields are written, as agreed. Everything else is left to the PO and BA.

```markdown
Title: <verb> <thing> (short, under 80 characters)

Description:
Why: one or two sentences linking to the ADS or ADR section.
What: the change in plain words.
Out of scope: ...
Source: <Confluence URL>

Acceptance criteria:
- Given ... when ... then ...
- Given ... when ... then ...
```

Added automatically: label `ai-drafted`, and the source link in the description. Not set: epic, sprint, priority, assignee, estimate, components.

## Verification document

Unlike the pages above, this one is not a Confluence page. A verify session writes it and the server stores it as the `verification` stage document (`artifacts/<task_id>/verification.v<N>.md`). The skill is `orchestrator-agent/skills/verification/SKILL.md`.

```markdown
# Verification: <short title>

## Summary
## Criteria
- **AC1** — met — <one-line observation> — evidence: `<absolute path>`
- **AC2** — not met — <what was seen instead> — evidence: `<absolute path>`
- **AC3** — not verifiable — <one-line reason>
## Manual steps
## Defects found
- <what, where, how to reproduce; never a fix>
```

- Every acceptance criterion of the requirement appears exactly once, by its AC number. The verdict is exactly `met`, `not met` or `not verifiable`.
- `met` and `not met` need at least one evidence file inside the task's evidence folder. `not verifiable` needs a reason.
- The server rebuilds Summary (counts per verdict) and Manual steps (the handovers the developer finished) itself. It orders the criteria `not verifiable`, `not met`, then `met`.
- A document that breaks these rules is refused when it is stored, with the problems listed.

## What is checked

- A pulled page that lacks a required heading is reported when it is used as input, not rejected.
- An ADR with status `Superseded` is never used as a design input.
- A story proposal is checked in code for a title, a description and at least one acceptance criterion before it can be approved.
