import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.SDLC_DATA_DIR = mkdtempSync(join(tmpdir(), "sdlc-tier-evidence-"));
const { tierEvidence, formatTierEvidence } = await import("../plugins/sdlc/stores/tier-evidence.js");

type Row = Parameters<typeof tierEvidence>[0][number];
const row = (task_id: string, tier: Row["tier"], retries: number, fails: number, suggested?: "small" | "medium" | "large", stage = "done"): Row => ({
  task_id, project_root: "my-api", status: "assessed", tier, sessions: 1, addendum_sessions: 0,
  assessment: suggested ? { difficulty: "low", risk: "low", suggested_tier: suggested } as Row["assessment"] : null,
  outcome: { type: "outcome", at: "t", task_id, stage, retry_count: retries, test_failures: fails, files_changed: 2 },
});
const cost = (c: number) => ({ dispatches: 1, input_tokens: 10, output_tokens: 10, cost_usd: c, reported: 1, duration_ms: 1000 });

test("evidence is grouped by the tier a task ran on, with first-pass rate, retries and cost per finished task", () => {
  const rows = [
    row("a", "small", 0, 0, "small"), row("b", "small", 2, 1, "small"), row("c", "large", 0, 0, "large"),
    row("d", "large", 0, 0, "small"), row("e", "small", 0, 0, "small", "implementation"),
  ];
  const ev = tierEvidence(rows, { a: cost(1), b: cost(3), c: cost(5), e: cost(9) });
  assert.equal(ev.by_tier.small.tasks, 3);
  assert.equal(ev.by_tier.small.finished, 2);
  assert.equal(ev.by_tier.small.first_pass, 1);
  assert.equal(ev.by_tier.small.retries, 2);
  assert.equal(ev.by_tier.small.cost_per_finished, (1 + 3 + 9) / 2);
  assert.equal(ev.by_tier.large.finished, 2);
  assert.equal(ev.by_tier.large.cost_per_finished, 5 / 2);
  assert.equal(ev.raised_by_floors, 1);
});

test("a task with no tier or no outcome is counted as unrouted, not put into a tier", () => {
  const ev = tierEvidence([row("a", null, 0, 0), { ...row("b", "small", 0, 0), outcome: null }], {});
  assert.equal(ev.unrouted, 1);
  assert.equal(ev.by_tier.small.tasks, 1);
  assert.equal(ev.by_tier.small.finished, 0);
});

test("the reading refuses to judge a small sample", () => {
  const ev = tierEvidence([row("a", "small", 3, 3, "small")], {});
  assert.match(ev.reading, /too few/i);
  assert.match(formatTierEvidence(ev), /too few/i);
});

test("the reading says when the small tier retries much more than the large tier, and never changes routing", () => {
  const rows = [
    ...Array.from({ length: 5 }, (_, i) => row(`s${i}`, "small", i < 3 ? 1 : 0, i < 3 ? 1 : 0, "small")),
    ...Array.from({ length: 5 }, (_, i) => row(`l${i}`, "large", 0, 0, "large")),
  ];
  const ev = tierEvidence(rows, {});
  assert.match(ev.reading, /small tier/i);
  assert.match(ev.reading, /nothing changes by itself/i);
});

test("a healthy small tier is reported as such", () => {
  const rows = [
    ...Array.from({ length: 5 }, (_, i) => row(`s${i}`, "small", 0, 0, "small")),
    ...Array.from({ length: 5 }, (_, i) => row(`l${i}`, "large", 0, 0, "large")),
  ];
  assert.match(tierEvidence(rows, {}).reading, /no sign/i);
});
