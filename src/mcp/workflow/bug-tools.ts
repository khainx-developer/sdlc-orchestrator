import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { wf, run, tid } from "./shared.js";

export function registerBugTools(server: McpServer): void {
  server.tool(
    "record_bug_reproduction",
    "For a task of kind bug in 'implementation': record the proof that the bug exists. Pass the completed dispatch_test_authoring_task (it wrote the failing test) and the run_tests dispatch with expect_fail=true that ran AFTER it and came back verdict red. The server reads both dispatch records itself; a vacuous or broken verdict is refused. Once recorded, dispatch_coding_task freezes that test for you. Until then, no fix is dispatched and the task cannot move to test.",
    { task_id: tid, test_dispatch_id: z.string().describe("the completed dispatch_test_authoring_task"), run_dispatch_id: z.string().describe("the run_tests (expect_fail=true) dispatch with verdict red") },
    (a) => run(() => wf.bugs.recordReproduction(a.task_id, a)),
  );
  server.tool(
    "record_cannot_reproduce",
    "Only when the human says in this chat that the bug cannot be reproduced (no failing test can be written). Needs their reason; it is logged. Lets the fix be dispatched without a frozen test. Refused in an autonomous run and for a hotfix. Do not use it because writing the test was hard: ask the human first.",
    { task_id: tid, reason: z.string() },
    (a) => run(() => wf.bugs.recordCannotReproduce(a.task_id, a.reason)),
  );
  server.tool(
    "record_root_cause",
    "For a task of kind bug, once the fix is coded and before the task reaches review: record the root cause in a sentence or two, and what would have caught it earlier (a test, a check, a rule). It is kept on the task. The lesson-mining session at review reads it and proposes a decision; when that session is off or has already run, the cause is parked as a learning candidate instead. Either way the human decides: nothing is written to learnings, knowledge or the repo until they approve.",
    { task_id: tid, cause: z.string(), would_have_caught_it: z.string().optional() },
    (a) => run(() => wf.bugs.recordRootCause(a.task_id, a)),
  );
}
