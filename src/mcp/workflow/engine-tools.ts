import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { engine, run, tid } from "./shared.js";

export function registerEngineTools(server: McpServer): void {
  server.tool(
    "advance_task",
    "Do the next step of a task's requirement -> design -> plan -> implementation -> test stages, chosen by the server from the task's state, not by you. Performs exactly ONE action and returns it with its outcome and the `next` action. dispatch: starts the stage skill (or, at implementation, the coding session on the task branch, scoped to the plan's Files touched, with the failed test output on a retry) with instructions the server builds from the earlier documents. run_tests: starts the repo's test command. wait_dispatch: waits up to wait_seconds (max 55) for the running dispatch, then records its document (with input_refs, skill_version and platform) or reports the failure. transition: moves the task on only when the server's gates allow it. await_human_answer, await_human_approval and needs_judgment do nothing: show the questions, ask for the approval or decide, then call again. A dispatch that changed files although read-only is untrusted and stops at needs_judgment. It never approves a gate, never waives one and never moves a task into verification. Tests passing moves the task to review; failing tests send it back to implementation until max_test_retries, then to review flagged needs_attention. A coding session that reports spec_wrong or needs_clarification, an edited frozen test, tests_first, a bug or refactor task and every stage after test are needs_judgment: the agent keeps those with the stage tools. Call it again until `next` is a human action. dry_run=true only reports the action.",
    { task_id: tid, wait_seconds: z.number().int().min(0).max(55).optional(), dry_run: z.boolean().optional() },
    (a) => run(() => engine.step(a.task_id, { wait_seconds: a.wait_seconds, dry_run: a.dry_run })),
  );
}
