/**
 * Test levels (option test_levels, docs/lifecycle-design.md "Test levels"). The plan's Test Plan labels each test with its level and the
 * acceptance criterion it covers, and the server checks that on the stored plan before the task may start implementation:
 *
 *   - [unit] AC1 <behaviour> ...      fast test of one piece of logic
 *   - [api]  AC2 <behaviour> ...      calls the real API or integrated components
 *   - [e2e]  AC3 <behaviour> ...      a critical user journey, only when one is at stake
 *   - [none] AC4 <why no test> ...    a criterion that is deliberately not tested, with the reason
 *
 * Code checks the SHAPE: every test is labelled, names a criterion that exists, and every criterion is covered or has a reason.
 * Whether the level is the right one for the risk is a judgement: the review gets the map below and reports it.
 */
import { extractAcceptanceCriteria } from "../shared/criteria.js";

export const TEST_LEVELS = ["unit", "api", "e2e", "none"] as const;
export type TestLevel = (typeof TEST_LEVELS)[number];

export interface TestPlanItem { level: TestLevel | null; criteria: string[]; text: string }
export interface TestLevelsCheck {
  ok: boolean;
  items: TestPlanItem[];
  /** criterion id -> the levels of the tests that cover it ("none" when the plan says it is not tested) */
  coverage: Record<string, TestLevel[]>;
  problems: string[];
}

const LABEL = /^\s*(?:[-*+]|\d+[.)])\s+\[\s*(unit|api|e2e|none)\s*\]\s*(.*)$/i;
const ITEM = /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/;
const AC_ID = /\bAC\s?(\d+)\b/gi;
/** The criterion ids an item covers are the ones written right after the label (`AC1`, `AC1, AC2`); a criterion only mentioned later in the text is not covered by it. */
const LEADING_IDS = /^(AC\s?\d+(?:\s*(?:,|&|\+|and)\s*AC\s?\d+)*)/i;

/** The text under `## Test Plan`, up to the next heading of the same or a higher level; null when there is none. */
function testPlanSection(md: string): string[] | null {
  const lines = md.split(/\r?\n/);
  const start = lines.findIndex((l) => /^#{1,6}\s*Test Plan\b/i.test(l));
  if (start < 0) return null;
  const level = /^#+/.exec(lines[start])![0].length;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) { const m = /^(#{1,6})\s/.exec(lines[i]); if (m && m[1].length <= level) { end = i; break; } }
  return lines.slice(start + 1, end);
}

/** The items of the Test Plan with their level label and criterion ids. Indented lines continue the item above. */
export function parseTestPlan(md: string): TestPlanItem[] | null {
  const body = testPlanSection(md);
  if (!body) return null;
  const items: TestPlanItem[] = [];
  for (const line of body) {
    const top = /^\s{0,3}(?:[-*+]|\d+[.)])\s/.test(line);
    if (top) {
      const lab = LABEL.exec(line);
      const text = (lab ? lab[2] : (ITEM.exec(line)?.[1] ?? "")).trim();
      items.push({ level: lab ? (lab[1].toLowerCase() as TestLevel) : null, criteria: [], text });
    } else if (line.trim() && items.length) items[items.length - 1].text += ` ${line.trim()}`;
  }
  for (const it of items) it.criteria = it.level ? [...new Set([...(LEADING_IDS.exec(it.text)?.[1] ?? "").matchAll(AC_ID)].map((m) => `AC${m[1]}`))] : [];
  return items;
}

/**
 * Check a plan's Test Plan. `requirement` is the requirement document when there is one: criterion ids are then checked against its
 * acceptance criteria, and every criterion must be covered. Without it only the labels and the criterion references are checked.
 */
export function checkTestLevels(plan: string, requirement?: string | null): TestLevelsCheck {
  const items = parseTestPlan(plan);
  const problems: string[] = [];
  const coverage: Record<string, TestLevel[]> = {};
  if (!items) return { ok: false, items: [], coverage, problems: ["the plan has no '## Test Plan' section"] };
  if (!items.length) return { ok: false, items, coverage, problems: ["the Test Plan lists no tests"] };
  const unlabelled = items.filter((i) => !i.level);
  if (unlabelled.length) problems.push(`${unlabelled.length} Test Plan item(s) have no level label; start each with [unit], [api], [e2e] or [none] (first: "${unlabelled[0].text.slice(0, 60)}")`);
  const known = requirement ? extractAcceptanceCriteria(requirement).map((c) => /^(AC\d+)/i.exec(c)![1].toUpperCase()) : null;
  const noRef = items.filter((i) => i.level && !i.criteria.length);
  if (noRef.length) problems.push(`${noRef.length} Test Plan item(s) name no acceptance criterion (write AC1, AC2...): "${noRef[0].text.slice(0, 60)}"`);
  for (const it of items) {
    if (!it.level) continue;
    if (it.level === "none" && it.text.replace(AC_ID, "").replace(/[\s:,\-–—.]+/g, " ").trim().split(" ").filter(Boolean).length < 3)
      problems.push(`a [none] item must say why that criterion is not tested (${it.criteria.join(", ") || "no criterion named"})`);
    for (const ac of it.criteria) (coverage[ac] ??= []).push(it.level);
  }
  if (known) {
    const unknown = Object.keys(coverage).filter((ac) => !known.includes(ac));
    if (unknown.length) problems.push(`the Test Plan names criteria the requirement does not have: ${unknown.join(", ")}`);
    const uncovered = known.filter((ac) => !coverage[ac]);
    if (uncovered.length) problems.push(`no test covers ${uncovered.join(", ")} (add a test, or a [none] item with the reason)`);
  }
  return { ok: !problems.length, items, coverage, problems };
}

/** One line per criterion for the reviewer: "AC1: unit, api" or "AC2: none". Criteria the plan never mentions are listed as "not covered". */
export function coverageLines(planOrContext: string, criteria: string[] = []): string[] {
  const items = parseTestPlan(planOrContext);
  if (!items?.some((i) => i.level)) return [];
  const cov: Record<string, string[]> = {};
  for (const it of items) if (it.level) for (const ac of it.criteria) (cov[ac] ??= []).push(it.level);
  const ids = [...new Set([...criteria.map((c) => /^(AC\d+)/i.exec(c)?.[1].toUpperCase()).filter(Boolean) as string[], ...Object.keys(cov)])];
  return ids.sort((a, b) => Number(a.slice(2)) - Number(b.slice(2))).map((ac) => `${ac}: ${cov[ac] ? [...new Set(cov[ac])].join(", ") : "not covered"}`);
}
