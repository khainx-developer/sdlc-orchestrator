import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { engine, run, tid } from "./shared.js";

export function registerEngineTools(server: McpServer): void {
  server.tool(
    "advance_task",
    "Do the next step of a task's requirement -> design -> plan -> implementation -> test -> review stages, chosen by the server from the task's state. Performs exactly ONE action and returns it with its `outcome`, `detail` and the `next` action. dispatch: starts the session of the stage with instructions the server builds from the earlier documents (at implementation scoped to the plan's files, with the failed test output on a retry). run_tests: starts the repo's test command. wait_dispatch: waits up to wait_seconds (max 55), then records the result. transition: moves on only when the gates allow it; failing tests go back to implementation until max_test_retries. review_result: applies the verdict of a finished review. await_human_answer, await_human_approval and needs_judgment do nothing: act for the human, then call again. At review a task that was corrected along the way gets one read-only lesson-mining session, whose proposed decisions are parked as memory candidates. It never approves or waives a gate, never moves a task into verification and never to done. Call it again until `next` is a human action. dry_run=true only reports the action.",
    { task_id: tid, wait_seconds: z.number().int().min(0).max(55).optional(), dry_run: z.boolean().optional(), start_review: z.boolean().optional().describe("only after the human accepted the optional independent AI review: at the review stage, start it (one read-only session; refused in an autonomous run)") },
    (a) => run(() => engine.step(a.task_id, { wait_seconds: a.wait_seconds, dry_run: a.dry_run, start_review: a.start_review })),
  );
}
