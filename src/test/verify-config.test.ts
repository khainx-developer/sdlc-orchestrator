import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

const dir = mkdtempSync(join(tmpdir(), "sdlc-vcfg-"));
process.env.SDLC_DATA_DIR = dir;
const cfgPath = join(dir, "config.json");
process.env.SDLC_CONFIG = cfgPath;
const repo = join(dir, "my-api");
mkdirSync(repo);

const { addProject, updateSetting } = await import("../config/config-edit.js");
const { verifySettings, verifySettingsView } = await import("../config/config.js");
const { registerConfigTools } = await import("../mcp/dispatch/config-tools.js");
const { registerSessionTools } = await import("../mcp/dispatch/session-tools.js");
const { registerKnowledgeTools } = await import("../mcp/dispatch/knowledge-tools.js");

writeFileSync(cfgPath, JSON.stringify({ default_platform: "claude", platforms: {} }));
addProject(repo);

test("verify settings defaults", () => {
  assert.deepEqual(verifySettings(repo), {
    url: null,
    start_command: null,
    headed: true,
    handover_timeout_minutes: 30,
    ready: false,
  });
});

test("verify_headed false and unset", () => {
  updateSetting(repo, "verify_headed", false);
  assert.equal(verifySettings(repo).headed, false);
  updateSetting(repo, "verify_headed", null);
  assert.equal(verifySettings(repo).headed, true);
});

test("verify_url and handover_timeout coercion", () => {
  updateSetting(repo, "verify_url", "https://app.example.test");
  assert.equal(verifySettings(repo).ready, true);
  assert.throws(() => updateSetting(repo, "verify_url", "ftp://x"), /http or https/);
  assert.throws(() => updateSetting(repo, "verify_url", "https://user:pw@host"), /userinfo/);
  assert.throws(() => updateSetting(repo, "verify_url", "bareword"), /http or https/);
  for (const bad of ["0", "-1", "abc"]) assert.throws(() => updateSetting(repo, "verify_handover_timeout", bad), /> 0/);
  updateSetting(repo, "verify_handover_timeout", "0.5");
  assert.equal(verifySettings(repo).handover_timeout_minutes, 0.5);
});

test("verifySettingsView redacts start_command", () => {
  updateSetting(repo, "verify_start_command", "SECRET=sk-ant-api03-abcdefghijklmnopqrstuvwxyz node app.js");
  const v = verifySettingsView(repo);
  assert.doesNotMatch(v.start_command ?? "", /sk-ant/);
  assert.match(v.start_command ?? "", /\[REDACTED:/);
});

test("no MCP tool writes orchestrator config", () => {
  const names: string[] = [];
  const stub = { tool: (name: string) => { names.push(name); } } as unknown as McpServer;
  registerConfigTools(stub);
  registerSessionTools(stub);
  registerKnowledgeTools(stub);
  const configWriter = /(^config_set|set_config|update_setting|write_config$)|(^set_.*config)/i;
  for (const n of names) assert.ok(!configWriter.test(n), `tool ${n} looks like a config writer`);
});