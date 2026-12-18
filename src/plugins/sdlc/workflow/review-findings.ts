export interface FindingGrades {
  blocker: number;
  major: number;
  minor: number;
}

export function gradeFindings(findings: string): FindingGrades {
  const grades: FindingGrades = { blocker: 0, major: 0, minor: 0 };
  for (const m of findings.matchAll(/\*\*F\d+\s*\(\s*(blocker|major|minor)\b/gi)) grades[m[1].toLowerCase() as keyof FindingGrades]++;
  return grades;
}

export const isSerious = (g: FindingGrades): boolean => g.blocker + g.major > 0;

export const isMinorOnly = (g: FindingGrades): boolean => g.minor > 0 && !isSerious(g);

export function gradeText(g: FindingGrades): string {
  return `${g.blocker} blocker, ${g.major} major, ${g.minor} minor`;
}
