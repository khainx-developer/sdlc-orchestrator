# 0014 Model tiers, with a small model's assessment and hard floors in code

Status: Accepted

## Context

Routing is fixed in code. Triage flags pick the heavy or light pipeline by two thresholds (8 files, or 4 files with no precedent) that were set by guess. The only model escalation is `retry_model`, used when tests failed on a previous try. Nothing reads the evidence that the server already records (`triage-log.jsonl`, dispatch `meta.json`, test results), so the thresholds are never checked. Routing from evidence is open in issue #58.

## Decision

1. Model tiers are model groups: a `small` group and a `large` group. A group names a model per platform, as model groups do today.
2. A small model assesses each task before work starts. It returns a structured result: difficulty, risk and the tier it suggests. Optionally it also returns a rewritten worker prompt.
3. Code chooses the tier. A pure function in the domain reads the assessment and the policy, and returns the tier with its reasons. The model does not choose the tier itself.
4. Hard floors always win and always mean the large tier: `breaking`, `not reversible`, an assessment that is missing or does not parse, and a test failure on an earlier try. Each floor is a rule in code with a test.
5. A rewritten prompt adds context only. It cannot change the scope, the gates, the restrictions or the frozen tests. Its text is untrusted data and goes through redaction like any other.
6. The change ships in three steps. Each step waits for evidence from the one before:
   - Step 1, log only: the small model assesses every task, but the route is still the current one. The assessment is recorded next to the real outcome (retries, test failures, files changed).
   - Step 2, route on the assessment: the tier is chosen by the function above. A setting turns it off and returns to the current thresholds.
   - Step 3, prompt rewrite: the small model also rewrites the worker prompt. Off by default.

## Why

- The current thresholds have no data behind them. Step 1 gives the data before any behaviour changes.
- A small model rates its own difficulty too optimistically. It is therefore never the only judge: the hard floors and the outcome data decide.
- A rule in code can be tested and refused by the server. A rule in a prompt cannot. This keeps the rule in [AGENTS.md](../../AGENTS.md): rules live in code, not prompts.
- A rewritten prompt is model output. The gates, the scope check and the restrictions stay in code, so a bad rewrite can only waste a session, not break a rule.
- Rejected: keep the thresholds forever. Nothing would test them. Rejected: let the small model pick the tier. Its rating is unreliable, and its text would be an input to a routing decision. Rejected: route by task size alone. It ignores risk, which is what the floors are for.

## Revisit when

- In step 1, the assessment often disagrees with the outcome (for example a "small" task that fails tests or needs a retry). Measure it with the evals in [cost-and-evals.md](../cost-and-evals.md).
- The assessment costs more than the cheaper routes save.
- Evidence from #58 shows a better signal than the assessment.
