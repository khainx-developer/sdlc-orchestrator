import { attempt } from "./attempt.js";
export function parseJsonc(raw: string): { data: any; hadComments: boolean } | null {
  const strict = attempt(() => ({ data: JSON.parse(raw), hadComments: false }));
  if (strict) return strict;
  try {
    const relaxed = raw.split(/\r?\n/).filter((l) => !/^\s*\/\//.test(l)).join("\n").replace(/,(\s*[}\]])/g, "$1");
    return { data: JSON.parse(relaxed), hadComments: true };
  } catch { return null; }
}
