import { conflictQuestionIds } from "../../../shared/decision-check.js";
import { parseOpenQuestions } from "./questions.js";
import { neverAutonomousReason } from "./autonomy.js";
import type { Workflow } from "./service.js";

export function acceptSuggestedAnswers(wf: Workflow, task_id: string, stage: string): string[] {
  const pol = wf.policy();
  if (pol.interactive_answers !== "accept_suggested") return [];
  const task = wf.getTask(task_id);
  const doc = wf.getArtifact(task_id, stage);
  if (neverAutonomousReason(task, pol.autonomy.never_autonomous, doc.content)) return [];
  const userOnly = conflictQuestionIds(doc.content);
  const withDefault = parseOpenQuestions(doc.content).filter((q) => q.suggested && !userOnly.includes(q.id.toUpperCase()));
  if (!withDefault.length) return [];
  wf.answerQuestions(task_id, stage, [], withDefault.map((q) => q.id), "suggested-answers", doc.version);
  for (const q of withDefault)
    wf.recordEdgeCase(task_id, `${stage} ${q.id}: ${q.question}`, `Accepted the suggested answer: ${q.suggested}`, `The ${stage} document suggested this answer and the task is not risky, so it was accepted without asking. Revise the ${stage} to change it.`);
  return withDefault.map((q) => q.id);
}
