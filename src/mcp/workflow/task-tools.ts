import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { wf, run, Flags, tid } from "./shared.js";

export function registerTaskTools(server: McpServer): void {
  server.tool(
    "create_task",
    "Register a task. Pass the triage flags (from the triage-task skill); the server picks the start stage from policy (heavy -> requirement, light -> implementation).",
    {
      project_root: z.string(), title: z.string(), description: z.string().optional(),
      source: z.enum(["jira", "github", "adhoc"]).describe("where the task came from: jira (a Jira issue), github (a GitHub issue; see get_repo_settings ticket_source and the github-issue-intake skill) or adhoc (plain text)"), flags: Flags,
      linked_refs: z.record(z.string(), z.any()).optional(), parent_task_id: z.string().optional(),
      related_repos: z.array(z.string()).optional(), coordinated_release: z.boolean().optional(),
      triage_dispatch_id: z.string().optional().describe("the completed triage-analysis dispatch (see triage-task): its repo-computed files_affected and has_precedent replace your text guesses in `flags`; both are logged. Omit it when no analysis ran"),
      kind: z.enum(["feature", "bug"]).optional().describe("bug = a known wrong behaviour: it is reproduced with a frozen failing test before any fix is dispatched (see record_bug_reproduction). Default feature"),
      hotfix: z.boolean().optional().describe("a production bug that cannot wait: starts at the light stage; needs ci_gate on; never skips the reproduction test, the AI review or the CI gate. Only with kind bug, and only when the human says it is a production bug"),
      base_branch: z.string().optional().describe("branch this story starts from and is reviewed against. Omit it to use what the repo has checked out now (the human's 'I am on dev, start story A'); the result's base_branch says what was chosen"),
    },
    (a) => run(() => wf.createTask(a))
  );
  server.tool("get_task_state", "Stage, flags, history, branch, children, artifacts and last edge case.", { task_id: tid }, (a) => run(() => wf.getTask(a.task_id)));
  server.tool(
    "set_task_base", "Change the branch a story starts from, e.g. the human says 'no, base it on release'. Only matters before the task branch exists; an existing branch is not rebased.",
    { task_id: tid, base_branch: z.string() },
    (a) => run(() => wf.setBase(a.task_id, a.base_branch))
  );
  server.tool("find_task", "Resume lookup by task_id, Jira key, PR number or GitHub issue (write it as #123; a bare number is a PR).", { ref: z.string() }, (a) => run(() => wf.findTask(a.ref)));
  server.tool(
    "list_pending_tasks", "Non-terminal tasks for a repo. Pass project_root (absolute path) or repo (registered name from list_projects).",
    { project_root: z.string().optional(), repo: z.string().optional() },
    (a) => run(() => wf.listPending(wf.resolveRepo(a)))
  );
  server.tool("list_child_tasks", "Children created by task-breakdown.", { task_id: tid }, (a) => run(() => wf.listChildren(a.task_id)));
  server.tool("list_valid_transitions", "Next stages with allowed/blocked status and the blocking reason.", { task_id: tid }, (a) => run(() => wf.validTransitions(a.task_id)));
  server.tool(
    "transition_stage", "Validate against policy (gates, heavy pipeline, retry cap, coordinated release) and record the transition.",
    { task_id: tid, next_stage: z.string(), reason: z.string(), needs_attention: z.boolean().optional() },
    (a) => run(() => wf.transition(a.task_id, a.next_stage, a.reason, a.needs_attention))
  );
  server.tool(
    "handle_review_result",
    "Call when an AI review dispatch (dispatch_review_task) of a task in 'review' has completed. If the verdict is changes-requested and the findings are not all graded minor (a finding with no grade counts as serious; a hotfix always counts), and fewer than policy.review_retry_limit automatic fixes were used, the task goes back to implementation: continue with advance_task, which hands the findings to the coding session (`coding_instructions` holds them for a dispatch by hand). At the limit the task is parked (autonomous run) or flagged needs_attention, with the findings of every review in `review_history`: show them to the human. An approve verdict, a failed reviewer session or a review without a verdict changes nothing.",
    { task_id: tid, review_dispatch_id: z.string() },
    (a) => run(() => wf.handleReviewResult(a.task_id, a.review_dispatch_id))
  );
  server.tool(
    "handle_ci_result",
    "Only when the repo's option ci_gate is on. For a task in 'review' with a PR: read the PR's checks through the GitHub server and pass every check here (name, state as GitHub reports it, required = whether GitHub marks it required on the base branch, url, and the tail of the failing log). The server decides what they mean; do not interpret them yourself. 'pending': nothing stored, check again later (not in a loop). 'no_checks' or 'no_required_checks': never a pass, tell the human. 'retry_coding': start dispatch_coding_task with coding_instructions, run_tests, then check again. 'parked': show ci_history to the human. 'passed': the task may be marked done; the human merges. Never merge or push.",
    { task_id: tid, pr_number: z.number().int().positive(), head_sha: z.string().optional(),
      checks: z.array(z.object({ name: z.string(), state: z.string(), required: z.boolean().optional(), url: z.string().optional(), output: z.string().optional() })) },
    (a) => run(() => wf.handleCiResult(a.task_id, a))
  );
  server.tool(
    "update_task", "Change a task's title or description, at any stage, when the user asks or the ticket changed. The new text replaces the old one. Sessions already running keep the old text; later ones get the new. If documents are already written, also call record_change. The server refuses an edit that removes a never-autonomous keyword or changes a 'Kind:' line: give the user the command in the refusal.",
    { task_id: tid, title: z.string().optional(), description: z.string().optional() },
    (a) => run(() => wf.editTaskFromAgent(a.task_id, a))
  );
  server.tool("update_linked_refs", "Merge external refs (jira_key, github_issue, pr_number, ...).", { task_id: tid, linked_refs_patch: z.record(z.string(), z.any()) }, (a) => run(() => wf.updateLinkedRefs(a.task_id, a.linked_refs_patch)));
  server.tool(
    "delete_task", "PERMANENTLY remove a task and all its artifacts/history (use transition_stage -> cancelled to keep history instead). Only after the user explicitly confirms. Does not delete git branches.",
    { task_id: tid, include_children: z.boolean().optional() },
    (a) => run(() => wf.deleteTask(a.task_id, a.include_children))
  );
  server.tool(
    "set_dispatch_status", "Mark a dispatch in-flight/completed/failed (null clears). Refuses a second in-flight dispatch.",
    { task_id: tid, dispatch_id: z.string().nullable(), status: z.enum(["in-flight", "completed", "failed"]).nullable(), target_files: z.array(z.string()).optional() },
    (a) => run(() => wf.setDispatch(a.task_id, a.dispatch_id, a.status, a.target_files))
  );
  server.tool("check_file_overlap", "Other pending tasks on the same repo touching any of these files. same_base=false means the two stories branch from different branches, so they only meet if both are merged into one place later.", { task_id: tid, files: z.array(z.string()) }, (a) => run(() => wf.fileOverlaps(a.task_id, a.files)));
}
