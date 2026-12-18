import { FEATURE_OPTIONS, FEATURE_NEEDS, type FeatureOption } from "./config.js";
import { readRawConfig, writeRawConfig, projectKey } from "./config-store.js";

const SETTING_RULES: Record<"jira_project" | "confluence_space" | "confluence_root_page" | "docs_language", { re: RegExp; hint: string }> = {
  jira_project: { re: /^[A-Z][A-Z0-9_]{1,9}$/, hint: "a Jira project key such as PM or FLOW (capital letters and digits)" },
  confluence_space: { re: /^[A-Za-z0-9~_-]{1,255}$/, hint: "a Confluence space key such as ENG" },
  confluence_root_page: { re: /^[0-9]{1,20}$/, hint: "the numeric id of the page (the number in its URL)" },
  docs_language: { re: /^en$/, hint: "en (documents are English only)" },
};
export type AtlassianField = keyof typeof SETTING_RULES;

function effective(cfg: any, root: string | undefined, o: FeatureOption): boolean {
  const own = root ? cfg.projects?.[projectKey(cfg, root)]?.features?.[o] : undefined;
  return own ?? cfg.features?.[o] ?? false;
}

export function setFeatures(root: string | undefined, changes: Record<string, boolean | null>): { scope: string; features: Record<string, boolean> } {
  const cfg = readRawConfig();
  let holder: any = cfg;
  if (root) {
    const pk = projectKey(cfg, root);
    if (!cfg.projects?.[pk]) throw new Error(`${pk} is not registered; add it first: sdlc-orchestrator repos add <path>`);
    holder = cfg.projects[pk];
  }
  for (const [name, v] of Object.entries(changes)) {
    if (!(FEATURE_OPTIONS as readonly string[]).includes(name)) throw new Error(`unknown option '${name}'. Options: ${FEATURE_OPTIONS.join(", ")}`);
    holder.features ??= {};
    if (v === null) delete holder.features[name]; else holder.features[name] = v;
  }
  if (holder.features && !Object.keys(holder.features).length) delete holder.features;
  const pk = root ? projectKey(cfg, root) : undefined;
  for (const o of FEATURE_OPTIONS) {
    if (!(o in changes)) continue;
    const need = FEATURE_NEEDS[o];
    if (effective(cfg, root, o)) {
      for (const dep of need.needs) if (!effective(cfg, root, dep)) throw new Error(`${o} needs ${dep} to be on first: sdlc-orchestrator features set ${dep}=on${root ? " --repo <path>" : " --global"}`);
      if (pk) for (const k of need.settings) if (!cfg.projects[pk][k]) throw new Error(`${o} needs '${k}' for this repo first: ${k === "deploy_workflow" ? `sdlc-orchestrator config set ${k} <value> --repo <path>` : `sdlc-orchestrator atlassian set --repo <path> --${k.replaceAll("_", "-")} <value>`}`);
    } else {
      for (const other of FEATURE_OPTIONS) if (FEATURE_NEEDS[other].needs.includes(o) && effective(cfg, root, other)) throw new Error(`cannot turn ${o} off while ${other} is on (it needs ${o}); turn ${other} off first`);
    }
  }
  writeRawConfig(cfg);
  return { scope: pk ?? "global", features: holder.features ?? {} };
}

export function setAtlassian(root: string, changes: Partial<Record<AtlassianField, string | null>>): { project_root: string; settings: Record<string, string> } {
  const cfg = readRawConfig();
  const pk = projectKey(cfg, root);
  const p = cfg.projects?.[pk];
  if (!p) throw new Error(`${pk} is not registered; add it first: sdlc-orchestrator repos add <path>`);
  for (const [k, raw] of Object.entries(changes) as [AtlassianField, string | null][]) {
    const rule = SETTING_RULES[k];
    if (!rule) throw new Error(`unknown setting '${k}'. Settings: ${Object.keys(SETTING_RULES).join(", ")}`);
    if (raw === null) { delete p[k]; continue; }
    const v = String(raw).trim();
    if (!rule.re.test(v)) throw new Error(`${k}: expected ${rule.hint}`);
    p[k] = v;
  }
  for (const o of FEATURE_OPTIONS) {
    if (!effective(cfg, root, o)) continue;
    const gone = FEATURE_NEEDS[o].settings.find((k) => !p[k]);
    if (gone) throw new Error(`cannot clear '${gone}': option ${o} is on for this repo and needs it. Turn ${o} off first`);
  }
  writeRawConfig(cfg);
  return { project_root: pk, settings: Object.fromEntries(Object.keys(SETTING_RULES).filter((k) => p[k]).map((k) => [k, p[k]])) };
}
