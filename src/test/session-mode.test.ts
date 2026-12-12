import { test } from "node:test";
import assert from "node:assert/strict";
import { accessFor, permissionFor } from "../plugins/sdlc/dispatch/session-mode.js";
import { PLATFORMS } from "../ai-runtime-adapter/platforms/platforms.js";

const base = { prompt: "p", promptFile: "/p.md", projectRoot: "/r", extraReadRoots: [] as string[] };

test("only a coding session gets read-write; analysis and verify are read-only", () => {
  assert.equal(permissionFor("coding"), "read-write");
  assert.equal(permissionFor("analysis"), "read-only");
  assert.equal(permissionFor("verify"), "read-only");
  assert.equal(accessFor("analysis").readOnlyTools, undefined);
  assert.ok(accessFor("verify").readOnlyTools?.deny.includes("mcp__workflow-state"));
});

test("a read-only request is refused writes on every enforcing platform, whatever the tool list says", () => {
  const claude = PLATFORMS.claude.build({ ...base, ...accessFor("verify") }, {}, "p").args.join(" ");
  assert.match(claude, /--disallowedTools Edit,Write,MultiEdit,NotebookEdit,Bash,mcp__workflow-state/);
  assert.doesNotMatch(claude, /acceptEdits/);
  const copilot = PLATFORMS.copilot.build({ ...base, permission: "read-only" }, {}, "p").args.join(" ");
  assert.match(copilot, /--deny-tool write --deny-tool shell/);
  assert.doesNotMatch(copilot, /--allow-all-tools/);
});

test("the generic platform fills {mode} from the request label", () => {
  const inv = PLATFORMS.generic.build({ ...base, ...accessFor("coding") }, { command: "x", args: ["{mode}"] }, "p");
  assert.deepEqual(inv.args, ["coding"]);
});
