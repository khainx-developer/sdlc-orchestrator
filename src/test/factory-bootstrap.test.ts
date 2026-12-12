import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.SDLC_DATA_DIR = mkdtempSync(join(tmpdir(), "sdlc-boot-"));

test("the startup wiring registers the SDLC client, the same one the existing callers use", async () => {
  await import("../bootstrap.js");
  const { createFactoryClient } = await import("../ai-factory-core/client.js");
  const { factoryClient } = await import("../plugins/sdlc/dispatch/factory-client.js");
  assert.equal(createFactoryClient(), factoryClient);
});
