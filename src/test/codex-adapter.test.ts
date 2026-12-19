import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "sdlc-codex-"));
process.env.SDLC_DATA_DIR = join(dir, "data");

const { PLATFORMS, resolvePlatform } = await import("../ai-runtime-adapter/platforms/platforms.js");
const { BUILTIN_PLATFORM_IDS } = await import("../config/builtin-platforms.js");

const base = { prompt: "do the work", promptFile: join(dir, "d_1", "prompt.md"), projectRoot: dir, extraReadRoots: [] as string[] };
const on = (extra: object = {}) => ({ enabled: true, deny_read: [".env"], deny_commands: ["sudo"], sandbox: false, ...extra });

test("codex is a built-in platform", () => {
  assert.ok((BUILTIN_PLATFORM_IDS as readonly string[]).includes("codex"));
  assert.equal(resolvePlatform("codex", {}).platform.id, "codex");
});

test("codex analysis runs exec in a read-only sandbox with the prompt on stdin", () => {
  const inv = PLATFORMS.codex.build({ ...base, permission: "read-only" as const, model: "m1" }, {}, "p");
  assert.equal(inv.command, "codex");
  assert.deepEqual(inv.args, ["exec", "--json", "--sandbox", "read-only", "--model", "m1", "-"]);
  assert.equal(inv.stdin, "do the work");
});

test("codex coding uses the workspace-write sandbox, never the full-access one", () => {
  const inv = PLATFORMS.codex.build({ ...base, permission: "read-write" as const, model: "m1" }, {}, "p");
  assert.deepEqual(inv.args.slice(0, 4), ["exec", "--json", "--sandbox", "workspace-write"]);
  assert.ok(!inv.args.includes("danger-full-access"));
});

test("codex reports the rules it cannot enforce instead of hiding them", () => {
  const inv = PLATFORMS.codex.build({ ...base, permission: "read-write" as const, restrictions: on({ sandbox: true }) }, {}, "p");
  assert.equal(inv.restrictions!.applied.length, 1);
  assert.equal(inv.restrictions!.not_enforced.length, 2);
});

test("codex output is the last agent message and usage sums the finished turns", () => {
  const out = [
    '{"type":"thread.started","thread_id":"t"}',
    '{"type":"item.completed","item":{"id":"a","type":"agent_message","text":"first"}}',
    '{"type":"turn.completed","usage":{"input_tokens":10,"cached_input_tokens":4,"output_tokens":2,"reasoning_output_tokens":1}}',
    '{"type":"item.completed","item":{"id":"b","type":"agent_message","text":"final answer"}}',
    '{"type":"turn.completed","usage":{"input_tokens":5,"output_tokens":3}}',
  ].join("\n");
  assert.equal(PLATFORMS.codex.parseOutput(out), "final answer");
  assert.deepEqual(PLATFORMS.codex.parseUsage!(out), { input_tokens: 15, output_tokens: 6 });
});

test("codex output that is not JSON lines is returned as it is, and has no usage", () => {
  assert.equal(PLATFORMS.codex.parseOutput("plain text"), "plain text");
  assert.equal(PLATFORMS.codex.parseUsage!("plain text"), null);
});
