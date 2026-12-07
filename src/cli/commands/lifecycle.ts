/** `features`, `atlassian` and `docs`: the options of the full lifecycle (docs/lifecycle-design.md). Edited here only; the chat agent can read them, not change them. */
import { resolve } from "node:path";
import { setFeatures, setAtlassian, type AtlassianField } from "../../config/config-edit.js";
import { FEATURE_OPTIONS, FEATURE_NEEDS, featureStates, loadConfig, projectConfig } from "../../config/config.js";
import { optionOf, fwd } from "../args.js";

function fail(msg: string): never { console.error(msg); process.exit(1); }
const repoArg = (a: string[]) => { const r = optionOf(a, "repo"); if (a.includes("--repo") && !r) fail("--repo needs a path"); return r; };
const registered = () => Object.keys(loadConfig().projects ?? {});

function showFeatures(root: string) {
  console.log(root);
  const st = featureStates(root);
  for (const o of FEATURE_OPTIONS) {
    const s = st[o];
    console.log(`  ${o.padEnd(16)} ${s.on ? "on " : "off"}  (${s.source})${s.missing.length ? `  NOT READY: needs ${s.missing.join(", ")}` : ""}  ${FEATURE_NEEDS[o].help}`);
  }
}

export function featuresCommand(a: string[]): void {
  const [sub, ...rest] = a;
  try {
    if (sub === "show") {
      const repo = repoArg(rest);
      const g = loadConfig().features ?? {};
      if (!repo) console.log(`global defaults: ${FEATURE_OPTIONS.filter((o) => g[o] !== undefined).map((o) => `${o}=${g[o] ? "on" : "off"}`).join(", ") || "(none, everything off)"}`);
      for (const r of repo ? [fwd(resolve(repo))] : registered()) showFeatures(r);
    } else if (sub === "set") {
      const repo = repoArg(rest), global = rest.includes("--global");
      if (!!repo === global) fail("give exactly one of --repo <path> or --global");
      const changes: Record<string, boolean | null> = {};
      for (const t of rest.filter((x, i) => x.includes("=") && rest[i - 1] !== "--repo")) {
        const [name, v] = t.split("=");
        if (!/^(on|off|default)$/.test(v)) fail(`${name}: expected on, off or default`);
        changes[name] = v === "on" ? true : v === "off" ? false : null;
      }
      if (!Object.keys(changes).length) fail("usage: features set <option>=on|off|default ... (--repo <path> | --global)");
      const r = setFeatures(repo, changes);
      console.log(`${r.scope}: ${Object.entries(r.features).map(([k, v]) => `${k}=${v ? "on" : "off"}`).join(", ") || "(no values; defaults apply)"}`);
    } else fail("usage: features show [--repo <path>] | features set <option>=on|off|default ... (--repo <path> | --global)");
  } catch (e: any) { fail(e.message); }
}

const FLAGS: [string, AtlassianField][] = [["jira-project", "jira_project"], ["space", "confluence_space"], ["root-page", "confluence_root_page"], ["language", "docs_language"]];

export function atlassianCommand(a: string[]): void {
  const [sub, ...rest] = a;
  const repo = repoArg(rest);
  try {
    if (sub === "set") {
      if (!repo) fail("usage: atlassian set --repo <path> [--jira-project KEY] [--space KEY] [--root-page ID] [--language en]   (an empty value clears a setting)");
      const changes: Partial<Record<AtlassianField, string | null>> = {};
      for (const [flag, key] of FLAGS) { const v = optionOf(rest, flag); if (rest.includes(`--${flag}`)) changes[key] = v === undefined || v === "" ? null : v; }
      if (!Object.keys(changes).length) fail("nothing to set: give --jira-project, --space, --root-page or --language");
      const r = setAtlassian(repo, changes);
      console.log(`${r.project_root}: ${Object.entries(r.settings).map(([k, v]) => `${k}=${v}`).join(", ") || "(nothing set)"}\nSite URL and login belong to the Atlassian MCP server, not to this config.`);
    } else if (sub === "show") {
      for (const r of repo ? [fwd(resolve(repo))] : registered()) {
        const p = projectConfig(r);
        console.log(`${r}\n  jira_project=${p?.jira_project ?? "-"}  confluence_space=${p?.confluence_space ?? "-"}  confluence_root_page=${p?.confluence_root_page ?? "-"}  docs_language=${p?.docs_language ?? "en"}`);
      }
    } else fail("usage: atlassian set --repo <path> [--jira-project KEY] [--space KEY] [--root-page ID] [--language en] | atlassian show [--repo <path>]");
  } catch (e: any) { fail(e.message); }
}

export function docsCommand(a: string[]): void {
  const [sub, ...rest] = a;
  if (sub !== "status") fail("usage: docs status [--repo <path>]");
  const repo = repoArg(rest);
  for (const r of repo ? [fwd(resolve(repo))] : registered()) {
    const st = featureStates(r);
    const pull = st.confluence_pull, push = st.confluence_push;
    const state = (s: typeof pull) => (!s.on ? "off" : s.missing.length ? `on, NOT READY (needs ${s.missing.join(", ")})` : "on, ready");
    console.log(`${r}\n  confluence_pull: ${state(pull)}\n  confluence_push: ${state(push)}\n  pages pulled: none (pulling is not built yet, so there is nothing to compare with Confluence)`);
  }
}
