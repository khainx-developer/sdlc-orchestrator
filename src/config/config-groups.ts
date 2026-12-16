import { BUILTIN_PLATFORM_IDS } from "./builtin-platforms.js";
import { GROUP_STRATEGIES, normalizeGroup, type GroupMember, type GroupDef, type GroupStrategy, type ResolvedGroup } from "./config.js";
import { readRawConfig, writeRawConfig } from "./config-store.js";
import { coerce } from "./config-settings.js";

const GROUP_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;

function parseMember(spec: string, cfg: any): GroupMember {
  const i = spec.indexOf(":");
  const platform = (i < 0 ? spec : spec.slice(0, i)).trim();
  const model = i < 0 ? "" : spec.slice(i + 1).trim();
  coerce("member", { kind: "platform", help: "" }, platform, cfg);
  return model ? { platform, model } : { platform };
}

export function checkModelGroup(name: string, memberSpecs: string[], cfg: any = readRawConfig()): GroupMember[] {
  if (!GROUP_NAME.test(name ?? "")) throw new Error("group name: 1-40 letters, digits, . _ or -, starting with a letter or digit");
  const known = new Set<string>([...BUILTIN_PLATFORM_IDS, ...Object.keys(cfg.platforms ?? {})]);
  if (known.has(name)) throw new Error(`'${name}' is a platform id; a group needs a different name`);
  if (!memberSpecs.length) throw new Error("a group needs at least one member: <platform>[:<model>]");
  const members = memberSpecs.map((m) => parseMember(m, cfg));
  const seen = new Set<string>();
  for (const m of members) {
    const k = `${m.platform}:${m.model ?? ""}`;
    if (seen.has(k)) throw new Error(`member '${k}' appears twice`);
    seen.add(k);
  }
  return members;
}

export function setModelGroup(name: string, memberSpecs: string[], strategy: GroupStrategy = "sequence"): { name: string; members: GroupMember[]; strategy: GroupStrategy; replaced: boolean } {
  if (!(GROUP_STRATEGIES as readonly string[]).includes(strategy)) throw new Error(`strategy '${strategy}' unknown (${GROUP_STRATEGIES.join(" or ")})`);
  const cfg = readRawConfig();
  const members = checkModelGroup(name, memberSpecs, cfg);
  const replaced = !!cfg.model_groups?.[name];
  const def: GroupDef = strategy === "rotate" ? { strategy, members } : members;
  cfg.model_groups = { ...(cfg.model_groups ?? {}), [name]: def };
  writeRawConfig(cfg);
  return { name, members, strategy, replaced };
}

export function removeModelGroup(name: string): { name: string; removed: boolean } {
  const cfg = readRawConfig();
  if (!cfg.model_groups?.[name]) return { name, removed: false };
  delete cfg.model_groups[name];
  if (!Object.keys(cfg.model_groups).length) delete cfg.model_groups;
  writeRawConfig(cfg);
  return { name, removed: true };
}

export function listModelGroups(): Record<string, ResolvedGroup> {
  const raw: Record<string, GroupDef> = readRawConfig().model_groups ?? {};
  return Object.fromEntries(Object.entries(raw).flatMap(([n, d]) => { const g = normalizeGroup(n, d); return g ? [[n, g]] : []; }));
}
