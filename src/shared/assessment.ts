const LEVELS = ["low", "medium", "high"] as const;
const TIERS = ["small", "medium", "large"] as const;
const GOAL_MAX = 1000;
const ITEM_MAX = 500;
const LIST_MAX = 20;
export const ADDENDUM_MAX = 1500;

export interface Assessment {
  difficulty: (typeof LEVELS)[number];
  risk: (typeof LEVELS)[number];
  suggested_tier: (typeof TIERS)[number];
}

export interface AssessedRequest {
  goal: string;
  acceptance_criteria: string[];
  out_of_scope: string[];
  open_questions: string[];
}

export interface AssessmentResult {
  assessment: Assessment;
  request: AssessedRequest | null;
  prompt_addendum: string | null;
}

const text = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim() && v.length <= max ? v.trim() : null);

function list(v: unknown): string[] | null {
  if (!Array.isArray(v) || v.length > LIST_MAX) return null;
  const out: string[] = [];
  for (const x of v) {
    const t = text(x, ITEM_MAX);
    if (t === null) return null;
    out.push(t);
  }
  return out;
}

export function parseRequest(value: unknown): AssessedRequest | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const o = value as Record<string, unknown>;
  if (Object.keys(o).sort().join(",") !== "acceptance_criteria,goal,open_questions,out_of_scope") return null;
  const goal = text(o.goal, GOAL_MAX);
  const acceptance_criteria = list(o.acceptance_criteria), out_of_scope = list(o.out_of_scope), open_questions = list(o.open_questions);
  if (goal === null || !acceptance_criteria || !out_of_scope || !open_questions) return null;
  return { goal, acceptance_criteria, out_of_scope, open_questions };
}

export function parseAssessmentResult(raw: string): AssessmentResult | null {
  const body = raw.trim();
  const fenced = /^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```$/.exec(body);
  let value: unknown;
  try { value = JSON.parse(fenced ? fenced[1] : body); } catch { return null; }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const o = value as Record<string, unknown>;
  const { request, prompt_addendum, ...rest } = o;
  if (Object.keys(rest).sort().join(",") !== "difficulty,risk,suggested_tier") return null;
  if (!LEVELS.includes(o.difficulty as never) || !LEVELS.includes(o.risk as never) || !TIERS.includes(o.suggested_tier as never)) return null;
  const parsed = request === undefined ? null : parseRequest(request);
  if (request !== undefined && !parsed) return null;
  const addendum = prompt_addendum === undefined ? null : text(prompt_addendum, ADDENDUM_MAX);
  if (prompt_addendum !== undefined && addendum === null) return null;
  return { prompt_addendum: addendum, assessment: { difficulty: o.difficulty as Assessment["difficulty"], risk: o.risk as Assessment["risk"], suggested_tier: o.suggested_tier as Assessment["suggested_tier"] }, request: parsed };
}

export function parseAssessment(raw: string): Assessment | null {
  return parseAssessmentResult(raw)?.assessment ?? null;
}
