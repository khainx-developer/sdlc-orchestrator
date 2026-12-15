import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { updatePolicy, policyVersion } from "../../plugins/sdlc/workflow/policy.js";
import { wf, run, tid } from "./shared.js";

export function registerGateTools(server: McpServer): void {
  server.tool(
    "update_policy", "Deep-merge a patch into policy.json. Rejected (nothing written) if the result fails schema validation.",
    { policy_patch: z.record(z.string(), z.any()) },
    (a) => run(() => { const p = updatePolicy(a.policy_patch); return { ok: true, version: policyVersion(p) }; })
  );
  server.tool("get_policy", "Current policy and its version stamp.", {}, () => run(() => { const p = wf.policy(); return { version: policyVersion(p), policy: p }; }));
  server.tool(
    "approve_stage", "Human approval for a gated stage. Never call on the user's behalf without them saying so. The verification stage cannot be approved from chat: the developer approves it in the local UI, and this tool refuses it. Exception: for a task enrolled in a live autonomous run, approved_by may be 'autonomous:<run_id>'; the server then checks policy.autonomy (plan_gate / breakdown, the never_autonomous list, open questions) and refuses with the reason, in which case park the task.",
    { task_id: tid, stage: z.string(), approved_by: z.string() },
    (a) => run(() => wf.approve(a.task_id, a.stage, a.approved_by))
  );
  server.tool("get_request_rewrite", "The assessment's rewrite of a task's request next to the original text, the user's decision and the version that is in use. status: none (no rewrite), pending (waiting for the user: no session may start for the task), approved (the approved version, edited or not, goes into the prompts) or rejected (the original text is used and the task goes to the full route). Show it to the user in full, original and rewrite side by side.", { task_id: tid }, (a) => run(() => wf.rewriteView(a.task_id)));
  server.tool(
    "decide_request_rewrite",
    "Record the user's decision on the rewritten request of a task: approved (optionally with `edited`, their corrected version, which is the one used), or rejected (the original text is used and the task goes to the full route). Never call it on the user's behalf without them saying so, and never from an autonomous run: it refuses names that start with 'autonomous:'. approved_by is the user's name.",
    { task_id: tid, decision: z.enum(["approved", "rejected"]), approved_by: z.string(), edited: z.object({ goal: z.string(), acceptance_criteria: z.array(z.string()), out_of_scope: z.array(z.string()), open_questions: z.array(z.string()) }).optional().describe("the user's corrected version of the rewrite; all four fields") },
    (a) => run(() => wf.decideRewrite(a.task_id, { decision: a.decision, by: a.approved_by, edited: a.edited }))
  );
  server.tool("check_gates", "Poll-tick helper: auto-approves gates whose timeout elapsed, returns events to notify the human about.", {}, () => run(() => wf.checkGates()));
}
