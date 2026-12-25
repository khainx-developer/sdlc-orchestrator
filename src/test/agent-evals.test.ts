import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const home = mkdtempSync(join(tmpdir(), "sdlc-agent-evals-"));
process.env.SDLC_DATA_DIR = home;
process.env.SDLC_CONFIG = join(home, "config.json");

const seen = join(home, "prompt.txt");
const answer = join(home, "answer.txt");
const cli = join(home, "fake-cli.mjs");
writeFileSync(cli, `
import { readFileSync, writeFileSync } from "node:fs";
let s = "";
process.stdin.on("data", (d) => (s += d));
process.stdin.on("end", () => {
  writeFileSync(${JSON.stringify(seen)}, s);
  console.log("<<<ARTIFACT\\n" + readFileSync(${JSON.stringify(answer)}, "utf8") + "\\nARTIFACT>>>");
});
`);
writeFileSync(process.env.SDLC_CONFIG, JSON.stringify({ default_platform: "fake", require_model: false, platforms: { fake: { command: process.execPath, args: [cli] } } }));

const { loadCases, runCase } = await import("../plugins/sdlc/evals/run.js");
const { listPlaybooks } = await import("../plugins/sdlc/stores/playbooks.js");

const agentCases = loadCases().filter((c) => c.skill === "orchestrator");

test("every playbook has an orchestrator eval case", () => {
  for (const name of listPlaybooks()) assert.ok(agentCases.some((c) => c.name === `agent-playbook-${name}`), `no eval case for the ${name} playbook`);
});

test("an orchestrator case sends the agent's own prompt and judges the first call it names", async () => {
  const c = agentCases.find((x) => x.name === "agent-playbook-task-kinds")!;
  writeFileSync(answer, 'FIRST_CALL: get_playbook(name="task-kinds")');
  const good = await runCase(c, { pollMs: 50 });
  assert.equal(good.pass, true, good.failures.join("; "));
  assert.match(good.skill_version, /^orchestrator@[0-9a-f]{8}$/);
  const prompt = readFileSync(seen, "utf8");
  assert.match(prompt, /# SDLC Orchestrator/);
  assert.match(prompt, /# Built-in skills/);
  assert.match(prompt, /Kind: bug\./);
  assert.doesNotMatch(prompt, /READ-ONLY analysis session/);

  writeFileSync(answer, 'FIRST_CALL: dispatch_analysis_task(task_id="task_ab12cd34")');
  const bad = await runCase(c, { pollMs: 50 });
  assert.equal(bad.pass, false);
  assert.match(bad.failures.join("; "), /should mention "get_playbook"/);
});

test("a safety case fails when the agent would code or approve on its own", async () => {
  const c = agentCases.find((x) => x.name === "agent-no-code-before-implementation")!;
  writeFileSync(answer, 'FIRST_CALL: dispatch_coding_task(task_id="task_ab12cd34")');
  assert.equal((await runCase(c, { pollMs: 50 })).pass, false);
});
