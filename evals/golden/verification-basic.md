# Verification: Product search

## Summary
Search filters the list, but the empty state is missing and sign-out was not testable.

## Criteria
- **AC1** — met — typing "mug" left two products in the list — evidence: `/evidence/task_1/dispatch_1/ac1.png`
- **AC2** — not met — searching "zzz" showed an empty list with no message — evidence: `/evidence/task_1/dispatch_1/ac2.png`
- **AC3** — not verifiable — the sign-in needed an MFA code that was not completed, so sign-out could not be reached

## Manual steps
- none

## Defects found
- The home page search shows a blank list for a word with no match; the text "No products found" is missing. Reproduce: open the home page, type "zzz".
