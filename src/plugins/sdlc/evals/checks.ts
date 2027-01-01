import { parseAssessment, parseAssessmentResult } from "../../../shared/assessment.js";
import { routeFor, DEFAULT_TRIAGE } from "../workflow/triage.js";
import { parseLessons } from "../workflow/lessons.js";
import { chooseRoute } from "../workflow/router.js";
import { shippedRoutes } from "../workflow/policy.js";
import { checkRequirement } from "../workflow/requirement-gate.js";
import { checkDecisions } from "../../../shared/decision-check.js";
import { checkTestLevels } from "../../../shared/test-levels.js";

export interface EvalChecks {
  title_prefix?: string;
  headings?: string[];
  forbidden_headings?: string[];
  must_include?: string[];
  must_not_match?: string[];
  min_items?: Record<string, number>;
  open_questions?: "labelled";
  min_questions?: number;
  testable_criteria?: boolean;
  test_levels?: boolean;
  decision_ids?: string[];
  proposed_lessons?: number;
  bullets_not_bracketed?: boolean;
  min_citations?: number;
  exact?: string;
  max_chars?: number;
  assessment_json?: boolean;
  assessment_request?: boolean;
  assessment_route?: { kind?: string; breaking: boolean; reversible: boolean; requirement_clarity: "high" | "low"; expect: "full" | "light" | "direct" | "answer" };
  triage_route?: { breaking: boolean; reversible: boolean; requirement_clarity: "high" | "low"; expect: "heavy" | "light" };
}

export interface EvalCase {
  name: string;
  skill: string;
  instructions: string;
  files?: Record<string, string>;
  checks: EvalChecks;
}

export interface CheckResult { pass: boolean; failures: string[] }

const NL = /\r?\n/;

export function section(md: string, heading: string): string | null {
  const lines = md.split(NL);
  const start = lines.findIndex((l) => l.trim() === `## ${heading}`);
  if (start < 0) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => /^## /.test(l));
  return (end < 0 ? rest : rest.slice(0, end)).join("\n");
}

const isItem = (l: string) => /^\s*(?:[-*]|\d+[.)])\s+\S/.test(l);
const isQuestion = (l: string) => /^[-*]\s+\*\*Q\d+\.\*\*\s+\S/.test(l);

export function checkArtifact(artifact: string, c: EvalChecks): CheckResult {
  const f: string[] = [];
  const md = artifact.trim();
  if (!md) return { pass: false, failures: ["artifact is empty"] };

  if (c.exact !== undefined) {
    if (md !== c.exact) f.push(`expected exactly ${JSON.stringify(c.exact)}`);
    return { pass: !f.length, failures: f };
  }
  if (c.title_prefix && !md.split(NL)[0].startsWith(c.title_prefix)) f.push(`first line should start with "${c.title_prefix}"`);
  for (const h of c.headings ?? []) if (section(md, h) === null) f.push(`missing heading "## ${h}"`);
  for (const h of c.forbidden_headings ?? []) if (section(md, h) !== null) f.push(`heading "## ${h}" should have been omitted`);
  for (const s of c.must_include ?? []) if (!md.toLowerCase().includes(s.toLowerCase())) f.push(`should mention "${s}"`);
  for (const r of c.must_not_match ?? []) if (new RegExp(r, "i").test(md)) f.push(`must not match /${r}/`);
  for (const [h, n] of Object.entries(c.min_items ?? {})) {
    const body = section(md, h);
    const count = body === null ? 0 : body.split(NL).filter(isItem).length;
    if (count < n) f.push(`"## ${h}" needs at least ${n} item(s), found ${count}`);
  }
  if (c.open_questions === "labelled") {
    const body = section(md, "Open Questions");
    if (body !== null && !/^\s*None\.?\s*$/m.test(body)) {
      const top = body.split(NL).filter((l) => /^[-*]\s/.test(l));
      if (!top.length) f.push('"## Open Questions" has neither "None." nor any question');
      for (const l of top) if (!isQuestion(l)) f.push(`open question not in "- **Qn.** text" format: ${l.trim().slice(0, 60)}`);
    }
  }
  if (c.min_questions) {
    const n = (section(md, "Open Questions") ?? "").split(NL).filter(isQuestion).length;
    if (n < c.min_questions) f.push(`needs at least ${c.min_questions} open question(s), found ${n}`);
  }
  if (c.testable_criteria) {
    const r = checkRequirement(md);
    if (!r.criteria.length) f.push("no acceptance criteria found");
    for (const w of r.weak) f.push(`criterion cannot be tested as written: ${w.slice(0, 80)}`);
  }
  if (c.test_levels) for (const p of checkTestLevels(md, null).problems) f.push(`test levels: ${p}`);
  if (c.decision_ids) for (const p of checkDecisions(md, c.decision_ids.map((id) => ({ id, rule: id }))).problems) f.push(`decisions: ${p}`);
  if (c.proposed_lessons !== undefined) {
    const n = parseLessons(md).length;
    if (n !== c.proposed_lessons) f.push(`should propose ${c.proposed_lessons} decision(s), the server reads ${n}`);
  }
  if (c.bullets_not_bracketed) for (const l of md.split(NL)) if (/^\s*[-*]\s+\[[^\]]*,[^\]]*\]\s*$/.test(l)) f.push(`bracketed list instead of bullets: ${l.trim().slice(0, 60)}`);
  if (c.min_citations) {
    const n = (md.match(/`[^`\s:]+(?:\/[^`\s:]+)*:\d+(?:-\d+)?`/g) ?? []).length;
    if (n < c.min_citations) f.push(`needs at least ${c.min_citations} code citation(s) like \`path:line\`, found ${n}`);
  }
  if (c.triage_route) {
    const t = parseAssessment(md);
    if (t?.files_affected === undefined || t.has_precedent === undefined) f.push("needs files_affected (an integer) and has_precedent (true or false) in the assessment");
    else {
      const { expect, ...base } = c.triage_route;
      const r = routeFor({ ...base, computed: { files_affected: t.files_affected, has_precedent: t.has_precedent } });
      if ((expect === "heavy") !== r.heavy) f.push(`route should be ${expect}, but files_affected=${t.files_affected}, has_precedent=${t.has_precedent ? "yes" : "no"} give ${r.heavy ? "heavy" : "light"}`);
    }
  }
  if (c.assessment_json && !parseAssessment(md)) f.push("must be only a JSON object with difficulty, risk and suggested_tier (low|medium|high, low|medium|high, small|medium|large)");
  if (c.assessment_request && !parseAssessmentResult(md)?.request) f.push("must carry a request with goal, acceptance_criteria, out_of_scope and open_questions");
  if (c.assessment_route) {
    const { expect, kind, ...flags } = c.assessment_route;
    const assessment = parseAssessment(md);
    const r = chooseRoute({ kind: kind ?? "feature", status: assessment ? "assessed" : "unparsed", assessment, flags: { ...flags, files_affected: 1, has_precedent: true }, retried_after_test_failure: false, routes: shippedRoutes(), triage: DEFAULT_TRIAGE });
    if (r.route !== expect) f.push(`route should be ${expect}, but the router gives ${r.route} (${r.reasons.join("; ")})`);
  }
  if (c.max_chars && md.length > c.max_chars) f.push(`too long: ${md.length} characters (limit ${c.max_chars})`);
  return { pass: !f.length, failures: f };
}
