import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "src");

const sources = (dir: string): string[] =>
  readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? sources(p) : p.endsWith(".ts") ? [p] : [];
  });

function commentLines(file: string): number[] {
  const text = readFileSync(file, "utf8");
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const found = new Map<number, number>();
  const visit = (n: ts.Node) => {
    for (const r of [...(ts.getLeadingCommentRanges(text, n.getFullStart()) ?? []), ...(ts.getTrailingCommentRanges(text, n.getEnd()) ?? [])])
      found.set(r.pos, sf.getLineAndCharacterOfPosition(r.pos).line + 1);
    n.getChildren(sf).forEach(visit);
  };
  visit(sf);
  return [...found.values()];
}

test("the code has no comments: names and the docs carry the reasoning", () => {
  const offenders = sources(SRC).flatMap((f) => commentLines(f).map((line) => `${relative(SRC, f)}:${line}`));
  assert.deepEqual(offenders, []);
});
