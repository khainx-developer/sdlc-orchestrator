
const MAX_CRITERIA = 40;
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s*)?(.+)$/;
const LABELLED = /^\s*(?:[-*+]\s*)?(?:\*\*)?(AC\s?\d+)(?:\*\*)?\s*[:.)\-–]\s*(.+)$/i;
const AC_HEADING = /^\s{0,3}(?:#{1,6}\s*(?:\d+[.)]\s*)?|\*\*)\s*acceptance criteria\b|^\s*acceptance criteria\s*:?\s*$/i;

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
