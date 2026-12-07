/** PR feedback tools (option pr_feedback): review comments and Sonar issues the agent read, the human's choice, the fix, and approved replies. */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { wf, run, tid } from "./shared.js";

const Item = z.object({
  source: z.enum(["comment", "sonar"]),
  id: z.string().describe("the GitHub comment id, or the Sonar issue key"),
  author: z.string().optional().describe("the commenter's GitHub login (Copilot's review comes from a bot login)"),
  file: z.string().optional(), line: z.number().int().optional(),
  type: z.string().optional().describe("Sonar: bug, vulnerability, code_smell, security_hotspot, coverage or duplication"),
  severity: z.string().optional(), text: z.string(),
  resolved: z.boolean().optional().describe("the review thread is resolved"), outdated: z.boolean().optional().describe("the comment is outdated (its line changed)"),
});

export function registerPrFeedbackTools(server: McpServer): void {
  server.tool(
    "report_pr_feedback",
    "Only when the repo's option pr_feedback is on. For a task in 'review' with a PR: pass the unresolved review comments (human and Copilot) read through the GitHub server, and the Sonar issues for the PR read through the Sonar server. Include `resolved`/`outdated` from GitHub. A failed build or test is NOT reported here: that is handle_ci_result. Report again after a fix so fixed items close and unfixed ones reopen. The server stores them as proposals; show the returned `items` as a numbered list and ask the human which to fix, which only need a reply, which to dismiss. Never fix anything on your own.",
    { task_id: tid, pr_number: z.number().int().positive(), items: z.array(Item) },
    (a) => run(() => wf.prFeedback.report(a.task_id, a))
  );
  server.tool(
    "decide_pr_feedback",
    "Only on the human's say-so in this chat. approve = fix in code, reply_only = answer the comment without changing code, dismiss = no action. A Sonar security hotspot cannot be approved (the human reviews it in Sonar; dismiss it afterwards). A comment from an author outside the repo's pr_feedback_authors list needs confirm_untrusted=true AND the human naming that author. Refused in an autonomous run.",
    { task_id: tid, approve: z.array(z.number().int()).optional(), reply_only: z.array(z.number().int()).optional(), dismiss: z.array(z.number().int()).optional(), confirm_untrusted: z.boolean().optional() },
    (a) => run(() => wf.prFeedback.decide(a.task_id, a))
  );
  server.tool(
    "start_pr_feedback_fix",
    "Send the approved items to a coding session. The task goes back to implementation and `coding_instructions` holds the items: start dispatch_coding_task with them, run_tests, push, review, then read the PR again and call report_pr_feedback and handle_ci_result. Counted against policy.pr_feedback_retry_limit (default 2 rounds); at the limit the task is flagged needs_attention and `items` are shown to the human.",
    { task_id: tid },
    (a) => run(() => wf.prFeedback.startFix(a.task_id))
  );
  server.tool("list_pr_feedback", "Every PR feedback item of a task with its status (proposed, approved, sent, fixed, dismissed, human_only, reply_only, answered).", { task_id: tid }, (a) => run(() => wf.prFeedback.list(a.task_id)));
  server.tool(
    "draft_pr_reply",
    "Write a reply to a review comment (item_id from report_pr_feedback). Nothing is posted: the draft is stored and shown to the human, who must approve it.",
    { task_id: tid, item_id: z.number().int(), text: z.string() },
    (a) => run(() => wf.prFeedback.draftReply(a.task_id, a.item_id, a.text))
  );
  server.tool(
    "approve_pr_reply",
    "Only on the human's say-so. Returns the exact text (`post_exactly`) and its hash. Post that text, unchanged, as a reply to the comment through the GitHub server, then call record_pr_reply_posted. Refused in an autonomous run.",
    { task_id: tid, reply_id: z.number().int() },
    (a) => run(() => wf.prFeedback.approveReply(a.task_id, a.reply_id))
  );
  server.tool(
    "record_pr_reply_posted",
    "After posting an approved reply: its url and the hash you posted. A hash that differs from the approved one is recorded as a mismatch. Only an approved reply can be recorded.",
    { task_id: tid, reply_id: z.number().int(), url: z.string().optional(), posted_hash: z.string().optional(), resolved_thread: z.boolean().optional() },
    (a) => run(() => wf.prFeedback.recordReplyPosted(a.task_id, a.reply_id, a))
  );
}
