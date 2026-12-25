# 0024 Require approval of the requirement and the design by default

Status: Accepted

## Context

With [0023](0023-ask-only-on-risky-requirements-and-plans.md), a task that was not risky went from requirement to implementation without stopping, and the design had no gate at all. In real use the human approved a requirement and then found coding had started without them seeing the design. "Risky" means breaking or irreversible, which misses most work where a wrong design is expensive.

## Decision

1. The shipped `policy.json` gates the requirement and the design with `when: always`.
2. The plan gate stays `when: risky`, and verification stays `always`.
3. Auto-approval stays an explicit override: "auto approve" in chat, an autonomous run (`autonomy.plan_gate`), or `auto_approve_after_hours`. The never-autonomous list still parks a task.
4. An existing `policy.json` is not rewritten.

## Why

- The human wants to see the requirement and the design before code is written.
- Rules live in code: the gate is policy the server enforces, not a line in the prompt.
- Gates are the human's to change, so an upgrade does not change them behind their back.

## Revisit when

- Approving two documents on small tasks costs more than the mistakes it catches.
