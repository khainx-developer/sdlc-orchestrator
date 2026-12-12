import { test } from "node:test";
import assert from "node:assert/strict";
import { pickExe } from "../ai-runtime-adapter/runtime/process.js";

test("pickExe: npm's extensionless shell script is skipped in favour of the .cmd shim", () => {
  const hits = ["C:\\Users\\me\\AppData\\Roaming\\npm\\claude", "C:\\Users\\me\\AppData\\Roaming\\npm\\claude.cmd"];
  assert.equal(pickExe(hits, "claude"), "C:\\Users\\me\\AppData\\Roaming\\npm\\claude.cmd");
});

test("pickExe: a real .exe beats a .cmd shim, and the copilot shim is ignored", () => {
  assert.equal(pickExe(["C:\\bin\\tool.cmd", "C:\\bin\\tool.exe"], "tool"), "C:\\bin\\tool.exe");
  assert.equal(pickExe(["C:\\x\\copilot-shim.exe", "C:\\n\\copilot.cmd"], "copilot"), "C:\\n\\copilot.cmd");
});

test("pickExe: with no usable hit it falls back to the first hit, then the command", () => {
  assert.equal(pickExe(["C:\\bin\\tool"], "tool"), "C:\\bin\\tool");
  assert.equal(pickExe([], "tool"), "tool");
});
