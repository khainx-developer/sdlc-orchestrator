export type DecisionVerdict = "follows" | "not applicable" | "conflict";

export interface DecisionRef {
  id: string;
  rule: string;
}

export interface DecisionLine {
  id: string;
  verdict: DecisionVerdict;
  detail: string;
}

export interface DecisionCheck {
  ok: boolean;
  lines: DecisionLine[];
  problems: string[];
}

export const DECISION_HEADING = "Decision Check";

const LINE = /^\s*[-*]\s+\*\*([DWG]\d+)\.?\*\*\s*(?:—|–|-|:)+\s*(follows|not applicable|conflict)\b\s*(?:—|–|-|:)*\s*(.*)$/i;
const QUESTION_REF = /(?:\b(requirement|design|plan)\s+)?\b(Q\d+)\b/i;

function sectionLines(markdown: string, heading: string): string[] {
  const lines = markdown.split(/\r?\n/);
  const at = lines.findIndex((l) => l.trim().toLowerCase() === `## ${heading}`.toLowerCase());
  if (at < 0) return [];
  const rest = lines.slice(at + 1);
  const end = rest.findIndex((l) => /^#{1,2}\s/.test(l));
  return end < 0 ? rest : rest.slice(0, end);
}

export function decisionLines(markdown: string): DecisionLine[] {
  return sectionLines(markdown, DECISION_HEADING).flatMap((l) => {
    const m = LINE.exec(l);
    return m ? [{ id: m[1].toUpperCase(), verdict: m[2].toLowerCase() as DecisionVerdict, detail: m[3].trim() }] : [];
  });
}

const mentionsQuestion = (lines: string[], id: string) => lines.some((l) => l.toUpperCase().includes(`**${id.toUpperCase()}.**`));

export function conflictQuestionIds(markdown: string): string[] {
  return decisionLines(markdown)
    .filter((l) => l.verdict === "conflict")
    .flatMap((l) => { const m = QUESTION_REF.exec(l.detail); return m && !m[1] ? [m[2].toUpperCase()] : []; });
}

function conflictProblem(line: DecisionLine, markdown: string, earlier: (stage: string) => string | null): string | null {
  const ref = QUESTION_REF.exec(line.detail);
  if (!ref) return `${line.id} is marked conflict without a question: add an Open Question that asks the user whether to follow or break it, and name it in the line (conflict — Q1)`;
  const question = ref[2].toUpperCase();
  const source = ref[1] ? earlier(ref[1].toLowerCase()) : markdown;
  if (source && mentionsQuestion(sectionLines(source, "Decisions"), question)) return null;
  if (source && mentionsQuestion(sectionLines(source, "Open Questions"), question)) return `${line.id} conflicts and the user has not answered ${question} yet`;
  return `${line.id} is marked conflict but ${ref[1] ? `the ${ref[1].toLowerCase()} has` : "there is"} no question ${question}`;
}

export function checkDecisions(markdown: string, decisions: DecisionRef[], earlier: (stage: string) => string | null = () => null): DecisionCheck {
  const lines = decisionLines(markdown);
  const problems: string[] = [];
  for (const d of decisions) {
    const line = lines.find((l) => l.id === d.id);
    if (!line) { problems.push(`${d.id} is not in "## ${DECISION_HEADING}" (rule: ${d.rule})`); continue; }
    if (line.verdict === "conflict") {
      const p = conflictProblem(line, markdown, earlier);
      if (p) problems.push(p);
    } else if (!line.detail) problems.push(`${d.id} says "${line.verdict}" without saying ${line.verdict === "follows" ? "how" : "why"}`);
  }
  return { ok: !problems.length, lines, problems };
}
