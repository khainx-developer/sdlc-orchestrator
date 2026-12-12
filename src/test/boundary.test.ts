import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "src");
const PEERS = ["workflow", "dispatch", "knowledge"];
const KNOWN_PEER_IMPORTS: string[] = [];
const ALLOWED_BELOW: Record<string, string[]> = {
  adapters: ["adapters", "shared"],
  core: ["core", "adapters", "shared"],
};
const NO_WORKFLOW_WORDS = ["analysis", "coding", "verify", "task", "stage", "branch"];

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? sources(p) : p.endsWith(".ts") ? [p] : [];
  });
}

export function importsOf(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/(?:from\s+|import\(\s*)["'](\.{1,2}\/[^"']+)["']/g)) out.push(m[1]);
  return out;
}

const unix = (p: string) => p.split(sep).join("/");

function areaOf(srcRelative: string): string {
  const parts = srcRelative.split(/[\\/]/);
  return parts[0] === "plugins" ? parts[2] : parts[0];
}

function layerOf(srcRelative: string): string {
  const first = srcRelative.split(/[\\/]/)[0];
  return ["plugins", "core", "adapters", "shared", "test"].includes(first) ? first : "outer";
}

export function edges(files: Record<string, string>): { from: string; to: string }[] {
  const out: { from: string; to: string }[] = [];
  for (const [file, text] of Object.entries(files)) {
    for (const spec of importsOf(text)) {
      const target = relative(SRC, resolve(SRC, dirname(file), spec)).replace(/\.js$/, "");
      out.push({ from: unix(file).replace(/\.ts$/, ""), to: unix(target) });
    }
  }
  return out;
}

export function peerViolations(files: Record<string, string>): string[] {
  return edges(files)
    .filter((e) => PEERS.includes(areaOf(e.from)) && PEERS.includes(areaOf(e.to)) && areaOf(e.from) !== areaOf(e.to))
    .map((e) => `${e.from} -> ${e.to}`)
    .sort();
}

export function layerViolations(files: Record<string, string>): string[] {
  return edges(files)
    .filter((e) => ALLOWED_BELOW[layerOf(e.from)] && !ALLOWED_BELOW[layerOf(e.from)].includes(layerOf(e.to)))
    .map((e) => `${e.from} -> ${e.to}`)
    .sort();
}

export function wordViolations(files: Record<string, string>): string[] {
  const out: string[] = [];
  for (const [file, text] of Object.entries(files)) {
    if (!ALLOWED_BELOW[layerOf(file)]) continue;
    for (const w of NO_WORKFLOW_WORDS) {
      if (new RegExp(`\\b${w}\\b`, "i").test(text)) out.push(`${unix(file)}: ${w}`);
    }
  }
  return out.sort();
}

export function spawnCallers(files: Record<string, string>): string[] {
  return Object.entries(files)
    .map(([f, t]) => [unix(f).replace(/\.ts$/, "").replace(/^plugins\/sdlc\//, ""), t] as const)
    .filter(([f, t]) => !f.startsWith("adapters/runtime/") && /\bspawn\(/.test(t))
    .map(([f]) => f)
    .sort();
}

export interface ImportStatement { spec: string; typeOnly: boolean }

export function importStatements(text: string): ImportStatement[] {
  const out: ImportStatement[] = [];
  for (const m of text.matchAll(/(?:^|\n)\s*(?:import|export)\s+(type\s+)?[^;]*?\s*from\s+["'](\.{1,2}\/[^"']+)["']/g)) out.push({ spec: m[2], typeOnly: !!m[1] });
  for (const m of text.matchAll(/import\(\s*["'](\.{1,2}\/[^"']+)["']\s*\)/g)) out.push({ spec: m[1], typeOnly: false });
  return out;
}

export function pluginBelowImports(files: Record<string, string>): string[] {
  const out: string[] = [];
  for (const [file, text] of Object.entries(files)) {
    const from = unix(file).replace(/\.ts$/, "");
    if (layerOf(from) !== "plugins") continue;
    for (const st of importStatements(text)) {
      const target = unix(relative(SRC, resolve(SRC, dirname(file), st.spec))).replace(/\.js$/, "");
      if (!["core", "adapters"].includes(layerOf(target))) continue;
      if (st.typeOnly || target === "core/client") continue;
      out.push(`${from.replace(/^plugins\/sdlc\//, "")} -> ${target}`);
    }
  }
  return [...new Set(out)].sort();
}

function load(): Record<string, string> {
  const files: Record<string, string> = {};
  for (const f of sources(SRC)) {
    const rel = relative(SRC, f);
    if (layerOf(rel) === "test") continue;
    files[rel] = readFileSync(f, "utf8");
  }
  return files;
}

const KNOWN_SPAWN_CALLERS = ["autopilot/agent", "autopilot/runner-log", "dispatch/verify-session", "stores/hooks"];

const KNOWN_PLUGIN_BELOW_IMPORTS: string[] = [
  "autopilot/agent -> adapters/runtime/process",
  "dispatch/context -> core/groups/rotation",
  "dispatch/factory-client -> adapters/platforms/platforms",
  "dispatch/factory-client -> core/events/bus",
  "dispatch/factory-client -> core/usage/usage",
  "dispatch/hook-subscriber -> core/events/bus",
  "dispatch/pipeline -> core/e2e-run",
  "dispatch/repo-instructions -> adapters/platforms/platforms",
  "dispatch/runner -> adapters/platforms/copilot-trust",
  "dispatch/runner -> adapters/platforms/platforms",
  "dispatch/runner -> adapters/runtime/local",
  "dispatch/runner -> adapters/runtime/process",
  "dispatch/runner -> adapters/runtime/work-clock",
  "dispatch/runner -> core/events/bus",
  "dispatch/runner -> core/execution/execute",
  "dispatch/runner -> core/execution/run-command",
  "dispatch/runner -> core/usage/usage",
  "dispatch/verify-session -> adapters/platforms/platforms",
  "dispatch/verify-session -> adapters/runtime/process",
  "stores/dispatch-record -> core/execution/record",
  "stores/hooks -> adapters/runtime/process",
  "stores/knowledge-storage -> adapters/restrictions/restrictions",
  "stores/usage -> core/usage/usage",
];

test("workflow, dispatch and knowledge do not import each other beyond the known list", () => {
  assert.deepEqual(peerViolations(load()), KNOWN_PEER_IMPORTS);
});

test("adapters import only shared and themselves; core imports only adapters, shared and itself", () => {
  assert.deepEqual(layerViolations(load()), []);
});

test("only adapters/runtime starts worker and command processes, beyond the known list", () => {
  assert.deepEqual(spawnCallers(load()), KNOWN_SPAWN_CALLERS);
});

test("core and adapters have no workflow words", () => {
  assert.deepEqual(wordViolations(load()), []);
});

test("a plugin reaches Core and the adapters only through core/client and type imports, beyond the known list", () => {
  assert.deepEqual(pluginBelowImports(load()), KNOWN_PLUGIN_BELOW_IMPORTS);
});

test("the layer scanner reports a lower layer importing a higher one, and nothing else", () => {
  const files = {
    [join("adapters", "a.ts")]: `import { x } from "../core/events/bus.js";\nimport { s } from "../shared/paths.js";\nimport { o } from "./b.js";`,
    [join("core", "c.ts")]: `import { a } from "../adapters/platforms/platforms.js";\nimport { p } from "../plugins/sdlc/workflow/service.js";\nimport { m } from "../mcp/dispatch/shared.js";\nimport { cli } from "../cli/index.js";\nimport { cfg } from "../config/config.js";`,
    [join("plugins", "sdlc", "dispatch", "d.ts")]: `import { a } from "../../../adapters/platforms/platforms.js";`,
  };
  assert.deepEqual(layerViolations(files), [
    "adapters/a -> core/events/bus",
    "core/c -> cli/index",
    "core/c -> config/config",
    "core/c -> mcp/dispatch/shared",
    "core/c -> plugins/sdlc/workflow/service",
  ]);
});

test("the plugin scanner allows core/client and type-only imports and reports every other core or adapter import once", () => {
  const files = {
    [join("plugins", "sdlc", "dispatch", "a.ts")]: [
      `import { c } from "../../../core/client.js";`,
      `import type { P } from "../../../adapters/platforms/platforms.js";`,
      `import { run } from "../../../adapters/runtime/local.js";`,
      `import { run2, type T } from "../../../adapters/runtime/local.js";`,
      `export { e } from "../../../core/events/bus.js";`,
      `const m = await import("../../../core/usage/usage.js");`,
      `import { own } from "./b.js";`,
    ].join("\n"),
    [join("plugins", "sdlc", "stores", "b.ts")]: `import { sh } from "../../../shared/paths.js";`,
    [join("mcp", "x.ts")]: `import { run } from "../adapters/runtime/local.js";`,
  };
  assert.deepEqual(pluginBelowImports(files), ["dispatch/a -> adapters/runtime/local", "dispatch/a -> core/events/bus", "dispatch/a -> core/usage/usage"]);
});

test("the peer scanner reports a cross-folder import", () => {
  const files = {
    [join("plugins", "sdlc", "workflow", "a.ts")]: `import { x } from "../dispatch/b.js";`,
    [join("plugins", "sdlc", "dispatch", "b.ts")]: `const m = await import("../knowledge/c.js");`,
    [join("plugins", "sdlc", "knowledge", "c.ts")]: `import { y } from "../../../shared/d.js";`,
  };
  assert.deepEqual(peerViolations(files), ["plugins/sdlc/dispatch/b -> plugins/sdlc/knowledge/c", "plugins/sdlc/workflow/a -> plugins/sdlc/dispatch/b"]);
});
