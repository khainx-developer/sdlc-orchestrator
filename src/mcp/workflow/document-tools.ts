import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { requireFeature } from "../../plugins/sdlc/workflow/features.js";
import { completedArtifact, readDispatchMeta } from "../../plugins/sdlc/stores/dispatch-store.js";
import { WorkflowError } from "../../shared/errors.js";
import { wf, run, tid } from "./shared.js";

export function registerDocumentTools(server: McpServer): void {
  server.tool(
    "record_stage_artifact", "Store a new version of a stage artifact as a Markdown file. After an analysis dispatch completes, pass its dispatch_id and omit content: the server copies the artifact (and skill_version/platform) from the dispatch itself, so do NOT paste the document back. Use content only for text you wrote yourself. The verification stage takes only the dispatch_id of a completed verify dispatch (never content): the server re-checks the document against the requirement's acceptance criteria and rebuilds it. input_refs names the prior artifacts it was built from.",
    {
      task_id: tid, stage: z.string(),
      dispatch_id: z.string().optional().describe("a completed analysis dispatch of this task; its artifact is stored"),
      content: z.string().optional().describe("the document text; give exactly one of content or dispatch_id"),
      input_refs: z.array(z.object({ stage: z.string(), version: z.number() })).optional(),
      skill_version: z.string().optional().describe("e.g. requirement-analysis@3a9f1c2d (dispatch returns this)"),
      platform: z.string().optional().describe("AI platform that produced it"),
    },
    (a) => run(() => {
      if ((a.content === undefined) === (a.dispatch_id === undefined)) throw new Error("give exactly one of content or dispatch_id");
      if (a.stage === "verification") {
        if (!a.dispatch_id) throw new WorkflowError("the verification stage is recorded from a completed verify dispatch: pass dispatch_id and omit content");
        return wf.recordVerification(a.task_id, a.dispatch_id);
      }
      const src = a.dispatch_id ? completedArtifact(a.task_id, a.dispatch_id, a.stage) : { content: a.content!, skill_version: undefined, platform: undefined };
      return wf.recordArtifact(a.task_id, a.stage, src.content, a.input_refs, a.skill_version ?? src.skill_version, a.platform ?? src.platform);
    })
  );
  server.tool(
    "check_requirement",
    "The requirement quality gate for a task's latest requirement document, read only: state passed | waived | failed, the acceptance criteria found, and the problems (no criteria, criteria that cannot be tested as written, unanswered open questions). The server applies the same check when the task tries to leave the requirement stage, so run it before offering to move on and show the human the problems.",
    { task_id: tid },
    (a) => run(() => wf.requirementGate(a.task_id)),
  );
  server.tool(
    "waive_requirement_gate",
    "Only when the human says so in this chat: let a task leave the requirement stage although its requirement fails the quality gate (no testable criteria, or open questions left). Needs their reason; it is logged and covers this version of the document only. Refused in an autonomous run. Try answering the questions or revising the requirement first.",
    { task_id: tid, reason: z.string() },
    (a) => run(() => wf.waiveRequirementGate(a.task_id, a.reason)),
  );
  server.tool(
    "check_test_levels",
    "Only when the repo's option test_levels is on. The test levels gate for a task's latest plan, read only: state passed | waived | failed, which levels cover each acceptance criterion, and the problems (a test with no level label, a test naming no criterion, a criterion no test covers). The server applies the same check when the task tries to start implementation.",
    { task_id: tid },
    (a) => run(() => { const g = wf.testLevelsGate(a.task_id); if (g.state === "off") requireFeature(wf.getTask(a.task_id).project_root, "test_levels"); return g; }),
  );
  server.tool(
    "waive_test_levels_gate",
    "Only when test_levels is on and the human says so in this chat: let a task start implementation although its plan's Test Plan fails the test levels gate. Needs their reason; it is logged and covers this version of the plan only. Refused in an autonomous run. Try revising the plan first.",
    { task_id: tid, reason: z.string() },
    (a) => run(() => wf.waiveTestLevelsGate(a.task_id, a.reason)),
  );
  server.tool("get_stage_artifact", "Latest version unless one is given.", { task_id: tid, stage: z.string(), version: z.number().optional() }, (a) => run(() => wf.getArtifact(a.task_id, a.stage, a.version)));
  server.tool(
    "get_open_questions",
    "Open Questions of a requirement/design document, parsed from its Markdown file by the server (no model work). Returns questions[{id,question,why,suggested}] and `display`: a ready-made chat block. Print `display` verbatim: it already contains the questions, how to answer them and the numbered Options, so add nothing and retype nothing. stage defaults to the task's current stage.",
    { task_id: tid, stage: z.string().optional() },
    (a) => run(() => wf.openQuestions(a.task_id, a.stage))
  );
  server.tool(
    "answer_open_questions",
    "Record the user's answers as a NEW version of the document: answered questions move from Open Questions to a Decisions section (their words, verbatim), unanswered stay open. Done by the server in one call, no dispatch and no rewriting. accept_suggested lists question ids whose suggested default the user explicitly accepted. Returns `display` (what is still open, how to answer, Options): print it verbatim. Only dispatch a revision afterwards if the user wants the answers worked into other sections.",
    {
      task_id: tid, stage: z.string(),
      answers: z.array(z.object({ id: z.string().describe("e.g. Q3"), answer: z.string() })).optional(),
      accept_suggested: z.array(z.string()).optional().describe("question ids, e.g. [\"Q1\",\"Q2\"], only when the user said to accept the suggestion"),
    },
    (a) => run(() => wf.answerQuestions(a.task_id, a.stage, a.answers ?? [], a.accept_suggested))
  );
  server.tool(
    "report_spec_wrong",
    "Send a task back because implementation proved an earlier document wrong (a coding dispatch result with spec_wrong=true, or a frozen test that cannot be satisfied). Pass the dispatch_id and omit `issue` to use the session's own spec_issue (do not copy it). Choose return_to: 'plan' if only the steps are wrong, 'design' if the approach is, 'requirement' if the goal itself is. The issue is added to that document's Open Questions as a new version (a plan approval is voided), the task moves back, and an edge case is logged. Capped by max_spec_wrong_returns. Print the returned `display` verbatim and wait for the human; never answer the question yourself.",
    { task_id: tid, return_to: z.enum(["requirement", "design", "plan"]), dispatch_id: z.string().optional(), issue: z.string().optional(), evidence: z.string().optional() },
    (a) => run(() => {
      let issue = a.issue;
      if (!issue && a.dispatch_id) {
        const m = readDispatchMeta(a.dispatch_id);
        if (m.task_id !== a.task_id) throw new Error(`dispatch ${a.dispatch_id} belongs to task ${m.task_id}, not ${a.task_id}`);
        if (!m.spec_wrong) throw new Error(`dispatch ${a.dispatch_id} did not report a wrong spec`);
        issue = m.spec_issue ?? undefined;
      }
      if (!issue) throw new Error("give dispatch_id of a spec_wrong dispatch, or issue text");
      return wf.reportSpecWrong(a.task_id, issue, a.return_to, a.evidence);
    })
  );
  server.tool(
    "record_change", "Log a small change request made after the documents were written (a rename, an extra edge case, a tweak) in the task's change log. The documents are NOT regenerated: coding and review sessions follow the log on top of them. Use this instead of revising the requirement or plan for anything that does not change scope, acceptance criteria or approach. Quote the user's request, and say in `affects` what it touches (a name, files, which document sections).",
    { task_id: tid, request: z.string().describe("the user's request, close to verbatim"), affects: z.string().optional().describe("what it touches: old and new names, files, document sections") },
    (a) => run(() => wf.recordChange(a.task_id, a.request, a.affects))
  );
  server.tool(
    "list_changes", "The task's change log (get_task_state also includes the active ones). all=true includes changes already folded into a document.",
    { task_id: tid, all: z.boolean().optional() },
    (a) => run(() => wf.listChanges(a.task_id, a.all ?? false))
  );
  server.tool(
    "fold_changes", "After a requirement/plan revision that already contains some change requests, mark them as folded so they stop being passed to sessions. folded_into names the document version, e.g. 'plan v3'. Omit ids to fold every active change.",
    { task_id: tid, folded_into: z.string(), ids: z.array(z.number().int()).optional() },
    (a) => run(() => wf.foldChanges(a.task_id, a.folded_into, a.ids))
  );
  server.tool(
    "record_edge_case", "Log a decision made by judgment because no policy rule matched. If the same decision should be the default next time, also park it with record_memory_candidate so the human can save or skip it.",
    { task_id: tid, description: z.string(), decision: z.string(), reasoning: z.string() },
    (a) => run(() => wf.recordEdgeCase(a.task_id, a.description, a.decision, a.reasoning))
  );
}
