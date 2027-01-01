const MARKDOWN = "- Write real Markdown: the `##` headings exactly as in the template, one bullet per list item (never a bracketed `[a, b, c]` list), no text outside the template. A human reads the stored file.";
const DECISIONS = "- DECISION CHECK. When the input lists PROJECT DECISIONS, they are rules from earlier work, so that a corrected mistake is not made again. Give every ID one line under \"Decision Check\": `follows` (say how, as the skill asks), `not applicable` (say why) or `conflict`. For a conflict, add an Open Question that asks the user whether to follow the decision or break it this once, and name it in the line: `- **D2** — conflict — Q1`. When the user already settled it in an earlier document, name that: `- **D2** — conflict — requirement Q1`. The server refuses a document that skips an ID.";
const REPO_FACTS = "- If you find a durable fact about the codebase (structure, convention, deprecated module, flaky test) that the repo's own instruction files do not mention, list it under \"Suggested repo-instruction additions\" so a human can commit it. Omit the section if there is nothing. Never present it as a requirement, step or finding.";

export function templateRules(skillBody: string): string {
  const rules = [
    /^```\r?\n# /m.test(skillBody) ? MARKDOWN : null,
    /^## Decision Check/m.test(skillBody) ? DECISIONS : null,
    /^## Suggested repo-instruction additions/m.test(skillBody) ? REPO_FACTS : null,
  ].filter((r) => r !== null);
  return rules.length ? `\nTEMPLATE RULES\n${rules.join("\n")}\n` : "";
}
