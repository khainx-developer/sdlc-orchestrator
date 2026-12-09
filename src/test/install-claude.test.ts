import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

test("install --target claude registers both MCP servers in user scope", () => {
  const entry = fileURLToPath(new URL("../cli/index.js", import.meta.url));
  const home = mkdtempSync(join(tmpdir(), "sdlc-inst-"));
  const r = spawnSync(process.execPath, [entry, "install", "--target", "claude", "--dry-run", "--github-token-env", "MY_GH_TOKEN"], {
    encoding: "utf8",
    env: { ...process.env, MY_GH_TOKEN: "secret-token-123", SDLC_DATA_DIR: home, HOME: home, USERPROFILE: home },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /would run claude mcp add --scope user workflow-state -- node /);
  assert.match(r.stdout, /would run claude mcp add --scope user dispatch -- node /);
  assert.match(r.stdout, /would run claude mcp add --transport http --scope user atlassian https:\/\/mcp\.atlassian\.com\/v2\/mcp/);
  assert.match(r.stdout, /would run claude mcp add --transport http --scope user github https:\/\/api\.githubcopilot\.com\/mcp\/ --header "Authorization: Bearer \*\*\*"/);
  assert.doesNotMatch(r.stdout + r.stderr, /secret-token-123/);
});
