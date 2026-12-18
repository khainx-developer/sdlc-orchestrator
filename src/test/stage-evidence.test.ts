import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.SDLC_DATA_DIR = mkdtempSync(join(tmpdir(), "sdlc-stage-evidence-"));
const { stageEvidence, formatStageEvidence } = await import("../plugins/sdlc/stores/stage-evidence.js");

type Rec = Parameters<typeof stageEvidence>[0][number];
type Tier = "small" | "medium" | "large";
let n = 0;
const session = (task_id: string, role: string, task_tier: Tier, stage_tier: Tier): Rec =>
  ({ type: "stage_session", at: "t", task_id, dispatch_id: `d${++n}`, role, task_tier, stage_tier });

test("sessions are grouped by stage, tier and whether the stage ran below, at or above the task tier", () => {
  const ev = stageEvidence([
    session("a", "requirement", "medium", "small"), session("b", "requirement", "small", "small"),
    session("a", "design", "medium", "large"), session("a", "coding", "medium", "medium"),
  ]);
  assert.deepEqual(ev.rows.filter((r) => r.role === "requirement" && r.stage_tier === "small").map((r) => [r.shift, r.sessions]).sort(), [["below", 1], ["same", 1]]);
  assert.equal(ev.rows.filter((r) => r.role === "requirement").map((r) => r.shift).sort().join(), "below,same");
  assert.equal(ev.rows.find((r) => r.role === "design")!.shift, "above");
  assert.equal(ev.rows.find((r) => r.role === "coding")!.shift, "same");
});

test("a second session of the same stage for the same task is a re-run", () => {
  const ev = stageEvidence([session("a", "requirement", "medium", "small"), session("a", "requirement", "medium", "small"), session("a", "requirement", "medium", "small"), session("b", "requirement", "medium", "small")]);
  assert.equal(ev.rows[0].sessions, 4);
  assert.equal(ev.rows[0].reruns, 2);
});

test("only the tasks asked for are counted", () => {
  const ev = stageEvidence([session("a", "plan", "small", "medium"), session("b", "plan", "small", "medium")], new Set(["a"]));
  assert.equal(ev.rows[0].sessions, 1);
});

test("the reading warns only when a lowered stage is re-run much more than one at the task tier, and only with enough sessions", () => {
  const few = stageEvidence([session("a", "requirement", "medium", "small"), session("a", "requirement", "medium", "small")]);
  assert.match(few.reading, /Too few sessions/);
  const recs: Rec[] = [];
  for (let i = 0; i < 6; i++) { recs.push(session(`l${i}`, "requirement", "medium", "small")); if (i < 4) recs.push(session(`l${i}`, "requirement", "medium", "small")); }
  for (let i = 0; i < 6; i++) recs.push(session(`s${i}`, "requirement", "small", "small"));
  const ev = stageEvidence(recs);
  assert.match(ev.reading, /requirement stage below the task tier is re-run 40% of the time against 0%/);
  assert.match(ev.reading, /STAGE_OFFSETS/);
});

test("the table prints one line per stage and tier, or says nothing is logged", () => {
  assert.match(formatStageEvidence({ rows: [], reading: "" }), /no stage sessions logged/);
  const text = formatStageEvidence(stageEvidence([session("a", "review", "small", "medium")]));
  assert.match(text, /review\s+medium\s+above\s+1\s+0/);
});
