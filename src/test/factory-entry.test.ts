import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FactoryClient } from "../ai-factory-core/client.js";

process.env.SDLC_DATA_DIR = mkdtempSync(join(tmpdir(), "sdlc-entry-"));

const core = await import("../ai-factory-core/client.js");

test("Core refuses to create a client while no plugin has registered one", () => {
  assert.throws(() => core.createFactoryClient(), /no factory client is registered/);
});

test("Core gives back the client that was registered", () => {
  const fake = { marker: "fake" } as unknown as FactoryClient;
  core.registerFactoryClient(() => fake);
  assert.equal(core.createFactoryClient(), fake);
});

test("a second registration is refused", () => {
  assert.throws(() => core.registerFactoryClient(() => ({}) as FactoryClient), /already registered/);
});
