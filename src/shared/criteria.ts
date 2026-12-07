/**
 * Acceptance criteria in a requirement or plan text. Shared by the review (which turns them into a checklist) and the requirement
 * quality gate (which refuses a requirement that has none), so both read the document the same way.
 */

const MAX_CRITERIA = 40;
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s*)?(.+)$/;
const LABELLED = /^\s*(?:[-*+]\s*)?(?:\*\*)?(AC\s?\d+)(?:\*\*)?\s*[:.)\-–]\s*(.+)$/i;
const AC_HEADING = /^\s{0,3}(?:#{1,6}\s*(?:\d+[.)]\s*)?|\*\*)\s*acceptance criteria\b|^\s*acceptance criteria\s*:?\s*$/i;

/**
 * The acceptance criteria in the requirement/plan text, as checklist lines "AC1: ...". Reads the list under an "Acceptance Criteria"
 * heading (bulleted or numbered; indented lines continue the item), plus any line already labelled "AC<n>:". Items keep their own
 * label when they have one and are numbered otherwise. Returns [] when the text has none: the caller then says so to the reviewer.
 */
export function extractAcceptanceCriteria(context: string): string[] {
  const lines = context.split(/\r?\n/);
  const found: { label?: string; text: string }[] = [];
  let inSection = false;
  for (const line of lines) {
    if (AC_HEADING.test(line)) { inSection = true; continue; }
    if (inSection) {
      if (/^\s{0,3}#{1,6}\s/.test(line) || /^\s*(?:---+|\*\*\*+)\s*$/.test(line)) { inSection = false; }
      else {
        const item = LIST_ITEM.exec(line);
        const lab = LABELLED.exec(line) ?? (item ? LABELLED.exec(item[1]) : null);
        if (lab) found.push({ label: lab[1].replace(/\s/g, "").toUpperCase(), text: lab[2].trim() });
        else if (item) found.push({ text: item[1].trim() });
        else if (line.trim() && /^\s+\S/.test(line) && found.length) found[found.length - 1].text += ` ${line.trim()}`;
        else if (line.trim() && !/^\s*\*\*.+\*\*:?\s*$/.test(line)) inSection = false; // prose ends the list
        continue;
      }
    }
    const lab = LABELLED.exec(line); // criteria written outside a heading, e.g. "AC1: ..."
    if (lab) found.push({ label: lab[1].replace(/\s/g, "").toUpperCase(), text: lab[2].trim() });
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const f of found) {
    const key = f.text.toLowerCase();
    if (!f.text || seen.has(key)) continue;
    seen.add(key);
    out.push(`${f.label ?? `AC${out.length + 1}`}: ${f.text}`);
  }
  return out.slice(0, MAX_CRITERIA);
}
