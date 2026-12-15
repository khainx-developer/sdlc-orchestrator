# 0013 Code picks the next step, not the chat agent

Status: Accepted (recorded later from [architecture.md](../architecture.md#decisions-and-when-to-revisit-them))

## Context

The chat agent used to read `SYSTEM_PROMPT.md` and choose the next step of a task. Each turn cost tokens, and the server could not refuse a step that was legal but wrong.

## Decision

The next step of a task is chosen by code in `src/plugins/sdlc/engine`. The engine is a new domain folder. It composes `workflow` and `dispatch` through its own ports. Only `engine/wire.ts` imports them, and nothing below the engine imports the engine. The engine is not in `ai-factory-core/`.

Milestones 1, 2a, 2b and 3 (autopilot wiring) cover requirement, design, plan, implementation, test and review handling.

## Why

- A new domain keeps the rule that `workflow`, `dispatch` and `knowledge` never import each other.
- It keeps the engine testable with fake ports.
- Core was rejected. It must stay plugin-neutral, and its test forbids the words task, stage and branch. "Which stage comes next" is the SDLC plugin's rule.
- `workflow` was rejected. It would have to import `dispatch`, or the reverse.
- `stores` was rejected. It must hold no rules.

## Revisit when

A second plugin needs the same step-picking. Then lift the generic part of `nextAction` and the executor into Core. Or `wire.ts` grows past one file of glue.
