---
name: triage-analysis
description: Stage skill (read-only). Measures from the repo how many files a ticket would touch and whether similar changes already exist, so triage does not guess from the ticket text.
---
# triage-analysis

Input: the ticket text (title and description). Output: two measured numbers, used by `create_task` to choose the heavy or light pipeline.

Rules
- Search the repository for the code the ticket is about: the feature or bug area, the names it mentions, and what calls or registers them. Use search and reading only. Do not design a solution.
- Judge by the repo, not by the ticket's wording. A ticket that sounds small can touch many files (a shared constant, a type used everywhere, copies of the same logic); one that sounds big can be a one-line change (a registry, a config entry).
- `files_affected`: the number of files you expect the change to modify or add, including tests and callers that must change with it. Count only files you found; list each one. Do not count files that merely read the changed code unchanged.
- `has_precedent`: `yes` only when you found an existing change of the same shape in this repo (a sibling module, handler, field or test that did the same thing) that the new work can follow; name it. `no` when you found nothing comparable. Similar technology elsewhere is not precedent.
- If the ticket names nothing you can find in the repo, say so under Notes and count what you can justify; do not invent files.
- Never write to the repo or run anything that changes state.

Output: only this template, as real Markdown. The `files_affected:` and `has_precedent:` lines must be exactly as shown (a machine reads them): a plain integer, and `yes` or `no`.

```
# Triage Analysis: <short title>

## Files Affected
files_affected: <integer>
- `<path>` — <why it changes>

## Precedent
has_precedent: yes|no
- `<path>` — <the existing change of the same shape>   (or "- none found")

## Notes
- <anything the numbers do not show, e.g. generated files, a shared type>   (omit this whole section if there is nothing)
```
