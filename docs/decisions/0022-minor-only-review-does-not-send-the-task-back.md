# 0022 A review whose findings are all minor does not send the task back

Status: Accepted (extends [0018](0018-review-changes-requested-is-a-tier-floor.md))

## Context

The code-review skill already grades each finding as `blocker`, `major` or `minor`, and says the verdict is `approve` only when there is no blocker and no major. The server ignored the grades and trusted the verdict line. A `changes-requested` review with only minor findings sent the task back to implementation, spent a coding session, and counted as a floor that moved every later session to `large` (0018).

## Decision

1. `handle_review_result` reads the grades from the findings (`gradeFindings` in `src/plugins/sdlc/workflow/review-findings.ts`).
2. A `changes-requested` review with at least one graded finding and none above `minor` is recorded with the action `clean`. The task stays in review, the grades are returned, and the human decides whether to fix them. The verdict is stored as the reviewer wrote it.
3. A finding with no grade counts as serious, so a review the parser cannot read behaves as before.
4. A hotfix is excluded: it needs an `approve` verdict, so a minor-only review still sends it back.
5. An `approve` that lists a blocker or a major is not changed, but the message tells the reader to look.

## Why

- Rules live in code. The grade was in the prompt only; now the server uses it, and a prompt that forgets cannot send a task back for a naming remark.
- Only a serious finding is evidence the tier was too weak, so only a serious review should count as the 0018 floor.
- Rejected: change the stored verdict to `approve`. The hotfix and deploy checks read the verdict, and the record should show what the reviewer said.

## Revisit when

- Tasks often come back with a defect that a minor-only review had listed. Then minor findings are graded too low.
- Reviewers rarely follow the `**F1 (grade, ...)**` format, so most reviews stay ungraded.
