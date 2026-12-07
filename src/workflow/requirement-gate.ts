/**
 * Requirement quality gate (docs/lifecycle-workflow.md, step 2.2a). A requirement must have testable acceptance criteria and no
 * unanswered open question before the task may leave the requirement stage. It is a check on the document, made by the server, so it
 * holds for every path: chat, the dashboard and an autonomous run. Only the human can overrule it (waive_requirement_gate).
 *
 * "Testable" here is what code can tell: there is at least one criterion, each is a real sentence, and none rests on a bare
 * adjective ("fast", "user-friendly") with no number, quoted text or code to check it against. It cannot tell a wise criterion from a
 * foolish one; the AI review and the human still judge that.
 */
import { extractAcceptanceCriteria } from "../shared/criteria.js";
import { parseOpenQuestions, type OpenQuestion } from "./questions.js";

/** A criterion needs at least this many words to say something that can be tested. */
const MIN_WORDS = 3;
/** Words that stand in for a requirement without stating one. */
const VAGUE = /\b(fast|quick(?:ly)?|slow|user[- ]friendly|intuitive|easy|easily|simple|robust|seamless(?:ly)?|appropriate(?:ly)?|properly|correctly|as needed|as expected|good|better|nice|reasonable|efficient(?:ly)?|etc\.?)\b/i;
/** Something concrete to test against: a number, quoted text, code, or a named outcome. */
const CONCRETE = /\d|["'`“”]|\b(error|status|returns?|rejects?|shows?|displays?|redirects?|sends?|stores?|logs?|denies|allows?|empty|null|true|false)\b/i;

export interface RequirementCheck {
  /** passed = no problem found */
  ok: boolean;
  criteria: string[];
  /** criteria that are too short or rest on a vague word, as the criterion text */
  weak: string[];
  open_questions: OpenQuestion[];
  /** one plain sentence per problem, for the human and the agent */
  problems: string[];
}

export function checkRequirement(markdown: string): RequirementCheck {
  const criteria = extractAcceptanceCriteria(markdown);
  const open_questions = parseOpenQuestions(markdown);
  const problems: string[] = [];
  const weak: string[] = [];
  if (!criteria.length) problems.push("the requirement has no acceptance criteria (a list under '## Acceptance Criteria', one testable statement each)");
  for (const c of criteria) {
    const text = c.replace(/^AC\d+:\s*/i, "");
    if (text.split(/\s+/).length < MIN_WORDS) { weak.push(c); continue; }
    if (VAGUE.test(text) && !CONCRETE.test(text)) weak.push(c);
  }
  if (weak.length) problems.push(`${weak.length} acceptance criterion/criteria cannot be tested as written (too short, or only a vague word such as fast or user-friendly): ${weak.map((w) => w.split(":")[0]).join(", ")}. Say what input gives what observable result`);
  if (open_questions.length) problems.push(`${open_questions.length} open question(s) are unanswered: ${open_questions.map((q) => q.id).join(", ")}`);
  return { ok: !problems.length, criteria, weak, open_questions, problems };
}
