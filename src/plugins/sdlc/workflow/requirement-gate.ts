import { extractAcceptanceCriteria } from "../../../shared/criteria.js";
import { parseOpenQuestions, type OpenQuestion } from "./questions.js";

const MIN_WORDS = 3;
const VAGUE = /\b(fast|quick(?:ly)?|slow|user[- ]friendly|intuitive|easy|easily|simple|robust|seamless(?:ly)?|appropriate(?:ly)?|properly|correctly|as needed|as expected|good|better|nice|reasonable|efficient(?:ly)?|etc\.?)\b/i;
const CONCRETE = /\d|["'`“”]|\b(error|status|returns?|rejects?|shows?|displays?|redirects?|sends?|stores?|logs?|denies|allows?|empty|null|true|false)\b/i;

export interface RequirementCheck {
  ok: boolean;
  criteria: string[];
  weak: string[];
  open_questions: OpenQuestion[];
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
