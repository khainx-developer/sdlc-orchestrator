import { test } from "node:test";
import assert from "node:assert/strict";
import { isPlatformInstalled } from "../ai-runtime-adapter/platforms/detect.js";
import { PLATFORMS } from "../ai-runtime-adapter/platforms/platforms.js";

test("an unknown platform and the generic one are never reported as installed", () => {
  assert.equal(isPlatformInstalled("no-such-platform"), false);
  assert.equal(isPlatformInstalled("generic"), false);
});

test("every built-in platform id is answered without throwing", () => {
  for (const id of ["claude", "copilot", "cursor"]) assert.equal(typeof isPlatformInstalled(id), "boolean", id + " " + PLATFORMS[id].command);
});
