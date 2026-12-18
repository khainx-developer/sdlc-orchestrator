import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.SDLC_DATA_DIR = mkdtempSync(join(tmpdir(), "sdlc-drift-"));
const { planDrift, planDriftBlock } = await import("../plugins/sdlc/dispatch/plan-drift.js");
const { reviewInstructions } = await import("../plugins/sdlc/dispatch/review.js");
const { planScope } = await import("../plugins/sdlc/engine/instructions.js");

test("a file in the diff that the plan does not list is unplanned, and a listed file that did not change is untouched", () => {
  const d = planDrift(["src/a.ts", "src/b.ts", "src/extra.ts"], ["src/a.ts", "src/b.ts", "src/c.ts"]);
  assert.deepEqual(d.unplanned, ["src/extra.ts"]);
  assert.deepEqual(d.untouched, ["src/c.ts"]);
});

test("a folder or a glob in the plan covers the files under it, and the repo's scope_allow list counts as planned", () => {
  const d = planDrift(["src/api/x.ts", "src/api/deep/y.ts", "docs/readme.md", "package-lock.json"], ["src/api/", "docs/*.md"], ["package-lock.json"]);
  assert.deepEqual(d, { unplanned: [], untouched: [] });
});

test("a plan with no Files touched list gives no drift, so nothing is reported", () => {
  assert.deepEqual(planDrift(["a.ts"], []), { unplanned: [], untouched: [] });
  assert.deepEqual(planDriftBlock({ unplanned: [], untouched: [] }), []);
});

test("the block lists both kinds, caps a long list and says new tests are expected", () => {
  const many = Array.from({ length: 20 }, (_, i) => `src/f${i}.ts`);
  const text = planDriftBlock({ unplanned: many, untouched: ["src/c.ts"] }).join("\n");
  assert.match(text, /PLAN SCOPE CHECK/);
  assert.match(text, /In the diff but not in the plan \(20\)/);
  assert.match(text, /\.\.\. and 5 more/);
  assert.match(text, /In the plan but not in the diff \(1\)[\s\S]*src\/c\.ts/);
  assert.match(text, /New tests the plan did not list are expected/);
});

test("the review instructions carry the check only when there is drift, and the plan's Files touched list feeds it", () => {
  const diff = { base: "main", files: ["src/a.ts", "src/extra.ts"], stat: " 2 files changed", patch: "", truncated: false, omitted: [] } as Parameters<typeof reviewInstructions>[0]["diff"];
  const plan = "# Plan\n\n## Files touched\n- `src/a.ts` (edit)\n- `src/c.ts` (edit)\n\n## Steps\n1. go\n";
  const withDrift = reviewInstructions({ context: "plan", branch: "story/x", diff, drift: planDrift(diff.files, planScope(plan)) });
  assert.match(withDrift, /PLAN SCOPE CHECK[\s\S]*src\/extra\.ts[\s\S]*src\/c\.ts[\s\S]*FILES CHANGED/);
  const clean = reviewInstructions({ context: "plan", branch: "story/x", diff, drift: planDrift(["src/a.ts"], ["src/a.ts"]) });
  assert.doesNotMatch(clean, /PLAN SCOPE CHECK/);
  assert.doesNotMatch(reviewInstructions({ context: "plan", branch: "story/x", diff }), /PLAN SCOPE CHECK/);
});
