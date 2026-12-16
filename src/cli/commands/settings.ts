import { resolve } from "node:path";
import { fwd } from "../args.js";
import { branchName, DEFAULT_BRANCH_PATTERN, tierGroups, TIERS, type ResolvedGroup } from "../../config/config.js";
import * as ce from "../../config/config-edit.js";

const groupMembers = (g: ResolvedGroup) => g.members.map((m) => `${m.platform}${m.model ? `:${m.model}` : ""}`).join(g.strategy === "rotate" ? " | " : " -> ");

function repoOption(rest: string[]): { repo: string | undefined; positional: string[] } {
  const ri = rest.indexOf("--repo");
  if (ri >= 0 && !rest[ri + 1]) { console.error("--repo needs a path"); process.exit(1); }
  return { repo: ri >= 0 ? rest[ri + 1] : undefined, positional: rest.filter((_, i) => ri < 0 || (i !== ri && i !== ri + 1)) };
}

function failWith(e: any): never {
  console.error(`error: ${e.message}`);
  process.exit(1);
}

export function reposCommand(a: string[]): void {
  const [sub, ...paths] = a;
  if (sub === "add") {
    for (const p of paths) {
      try { const r = ce.addProject(p); console.log(r.added ? `added ${r.project_root}` : `${r.project_root} is already registered`); } catch (e: any) { console.error(e.message); }
    }
  } else if (sub === "remove") {
    for (const p of paths) { const r = ce.removeProject(p); console.log(r.removed ? `removed ${r.project_root}` : `${r.project_root} was not registered`); }
  } else if (sub !== "list") { console.error("usage: repos list | add <path>... | remove <path>..."); process.exit(1); }
  const keys = Object.keys(ce.readRawConfig().projects ?? {});
  console.log(keys.length ? keys.join("\n") : "(no repos registered)");
}

export function modelCommand(a: string[]): void {
  const [sub, ...rest] = a;
  const { repo, positional } = repoOption(rest);
  if (sub === "show") {
    const cfg = ce.readRawConfig();
    const key = repo ? fwd(resolve(repo)) : undefined;
    const platformOf = (v: any) => v?.platform ?? v?.coding_platform ?? v?.analysis_platform ?? cfg.coding_platform ?? cfg.default_platform;
    console.log("platform models (platforms.<id>.model):");
    for (const [id, p] of Object.entries<any>(cfg.platforms ?? {})) console.log(`  ${id}: ${p?.model ?? "(CLI default)"}`);
    for (const [k, v] of Object.entries<any>(cfg.projects ?? {}).filter(([k]) => !key || k === key)) {
      console.log(`${k}: ${v?.model ?? `(platform default, ${platformOf(v)}: ${cfg.platforms?.[platformOf(v)]?.model ?? "CLI default"})`}`);
    }
    const groups = ce.listModelGroups();
    if (Object.keys(groups).length) {
      console.log("model groups (groups list):");
      for (const [n, g] of Object.entries(groups)) console.log(`  ${n}: ${groupMembers(g)}${g.strategy === "rotate" ? " (rotate)" : ""}`);
    }
    const tiers = TIERS.map((t) => { const g = tierGroups()[t]; return g ? `${t} (${groupMembers(g)})` : `${t} (not defined)`; }).join(", ");
    console.log(`Every session runs on the model group of the tier the assessment picks: ${tiers}. Define a tier with: groups add <small|medium|large> <platform>[:<model>]...; a tier without a group falls back to the nearest defined one, then to the repo model or the platform's own.`);
    return;
  }
  if (sub === "set") {
    if (!positional[0] || !repo) { console.error("usage: model set <name> --repo <path>"); process.exit(1); }
    try {
      const r = ce.updateSetting(repo, "model", positional[0]);
      console.log(`${r.scope}: model set to ${r.value}. A wrong name fails instantly at no cost. Reload your tool so the servers reread config.json.`);
    } catch (e: any) { failWith(e); }
    return;
  }
  if (sub === "reset") {
    if (!repo) { console.error("usage: model reset --repo <path>"); process.exit(1); }
    try { console.log(`${ce.updateSetting(repo, "model", null).scope}: model reset to the platform's model.`); } catch (e: any) { failWith(e); }
    return;
  }
  console.error("usage: model show | set <name> --repo <path> | reset --repo <path>");
  process.exit(1);
}

export function ticketsCommand(a: string[]): void {
  const [sub, ...rest] = a;
  const { repo, positional } = repoOption(rest);
  const fail = (m: string): never => { console.error(m); process.exit(1); };
  try {
    if (sub === "show") {
      const cfg = ce.readRawConfig();
      console.log(`global: ${cfg.ticket_source ?? "jira"}${cfg.ticket_source ? "" : "  (default)"}`);
      const repoKey = repo ? fwd(resolve(repo)) : undefined;
      for (const [k, v] of Object.entries<any>(cfg.projects ?? {})) if (v?.ticket_source && (!repoKey || k === repoKey)) console.log(`${k}: ${v.ticket_source}`);
      return;
    }
    if (sub !== "set" && sub !== "reset") fail("usage: tickets show [--repo <path>] | tickets set <jira|github> [--repo <path>] | tickets reset [--repo <path>]");
    if (sub === "set" && !positional[0]) fail("usage: tickets set <jira|github> [--repo <path>]");
    const r = ce.updateSetting(repo, "ticket_source", sub === "set" ? positional[0] : null);
    console.log(sub === "set" ? `${r.scope} ticket source set to ${r.value}. Reload your tool so the servers reread config.json.` : `${r.scope} ticket source reset.`);
  } catch (e: any) {
    fail(`error: ${e.message}`);
  }
}

export function branchCommand(a: string[]): void {
  const [sub, ...rest] = a;
  const { repo, positional } = repoOption(rest);
  const repoKey = repo ? fwd(resolve(repo)) : undefined;
  const sample = (root: string, pattern: string) => {
    const jira = branchName({ task_id: "task_ab12cd34", project_root: root, linked_refs: { jira_key: "PROJ-123" } }, pattern);
    const adhoc = branchName({ task_id: "task_ab12cd34", project_root: root }, pattern);
    return `${jira}   (no Jira key: ${adhoc})`;
  };
  if (sub === "show") {
    const cfg = ce.readRawConfig();
    const global = cfg.branch_pattern ?? DEFAULT_BRANCH_PATTERN;
    console.log(`global: ${global}${cfg.branch_pattern ? "" : "  (default)"}\n  e.g. ${sample("/repo", global)}`);
    const rows = Object.entries<any>(cfg.projects ?? {}).filter(([k, v]) => v?.branch_pattern && (!repoKey || k === repoKey));
    for (const [k, v] of rows) console.log(`${k}: ${v.branch_pattern}\n  e.g. ${sample(k, v.branch_pattern)}`);
    if (repoKey && !rows.length) console.log(`${repoKey}: no override, uses the global pattern`);
    return;
  }
  if (sub === "set") {
    if (!positional[0]) { console.error("usage: branch set <pattern> [--repo <path>]"); process.exit(1); }
    try {
      const r = ce.updateSetting(repo, "branch_pattern", positional[0]);
      console.log(`e.g. ${sample(repoKey ?? "/repo", positional[0])}`);
      console.log(`${repo ? r.scope : "global"} branch pattern set to ${r.value}. Reload your tool so the servers reread config.json.`);
    } catch (e: any) { failWith(e); }
    return;
  }
  if (sub === "reset") {
    try { console.log(`${ce.updateSetting(repo, "branch_pattern", null).scope} branch pattern reset.`); } catch (e: any) { failWith(e); }
    return;
  }
  console.error("usage: branch show | set <pattern> | reset  [--repo <path>]");
  process.exit(1);
}

export function configCommand(a: string[]): void {
  const [sub, ...rest] = a;
  const ri = rest.indexOf("--repo");
  if (ri >= 0 && !rest[ri + 1]) { console.error("--repo needs a path"); process.exit(1); }
  const repo = ri >= 0 ? rest[ri + 1] : undefined;
  const pos = rest.filter((_, i) => ri < 0 || (i !== ri && i !== ri + 1));
  try {
    if (sub === "show") console.log(JSON.stringify(ce.describeConfig(repo), null, 2));
    else if (sub === "add-project" && pos[0]) { const r = ce.addProject(pos[0]); console.log(r.added ? `added ${r.project_root}` : `${r.project_root} is already registered`); }
    else if (sub === "remove-project" && pos[0]) { const r = ce.removeProject(pos[0]); console.log(r.removed ? `removed ${r.project_root}` : `${r.project_root} was not registered`); }
    else if (sub === "set" && pos.length === 2) { const r = ce.updateSetting(repo, pos[0], pos[1]); console.log(`${r.scope}: ${r.key} = ${JSON.stringify(r.value)}`); }
    else if (sub === "unset" && pos.length === 1) { const r = ce.updateSetting(repo, pos[0], null); console.log(`${r.scope}: ${r.key} unset`); }
    else { console.error("usage: config show [--repo <path>] | add-project <path> | remove-project <path> | set <key> <value> [--repo <path>] | unset <key> [--repo <path>]"); process.exit(1); }
  } catch (e: any) { console.error(`error: ${e.message}`); process.exit(1); }
}

export function groupsCommand(a: string[]): void {
  const [sub, ...rest] = a;
  const fail = (m: string): never => { console.error(m); process.exit(1); };
  try {
    if (sub === "list") {
      const groups = ce.listModelGroups();
      const names = Object.keys(groups);
      if (!names.length) console.log("(no model groups; add one: groups add <name> <platform>[:<model>]...)");
      for (const n of names) console.log(`${n}: ${groupMembers(groups[n])}${groups[n].strategy === "rotate" ? "   (rotate: each dispatch starts at the next member)" : ""}`);
    } else if (sub === "add" && rest.filter((x) => x !== "--rotate").length >= 2) {
      const r = ce.setModelGroup(rest[0], rest.slice(1).filter((x) => x !== "--rotate"), rest.includes("--rotate") ? "rotate" : "sequence");
      console.log(`${r.replaced ? "replaced" : "added"} group ${r.name}${r.strategy === "rotate" ? " (rotate)" : ""}: ${groupMembers(r)}. Use it with: config set <role>.model_group ${r.name} [--repo <path>]. Reload your tool so the servers reread config.json.`);
    } else if (sub === "remove" && rest.length === 1) {
      const r = ce.removeModelGroup(rest[0]);
      console.log(r.removed ? `removed group ${r.name}` : `no group named ${r.name}`);
    } else fail("usage: groups list | add <name> <platform>[:<model>]... [--rotate] | remove <name>");
  } catch (e: any) { fail(`error: ${e.message}`); }
}
