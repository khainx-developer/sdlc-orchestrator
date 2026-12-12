import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { dataDir } from "../../shared/paths.js";
import type { PlatformOverride } from "../../ai-runtime-adapter/platforms/platforms.js";
import type { ContainerConfig } from "../../ai-runtime-adapter/runtime/container.js";
import type { RestrictionsConfig } from "../../ai-runtime-adapter/restrictions/restrictions.js";

export interface GroupMember {
  platform: string;
  model?: string;
}

export const GROUP_STRATEGIES = ["sequence", "rotate"] as const;
export type GroupStrategy = (typeof GROUP_STRATEGIES)[number];
export type GroupDef = GroupMember[] | { strategy?: GroupStrategy; members: GroupMember[] };
export interface ResolvedGroup { name: string; members: GroupMember[]; strategy: GroupStrategy }

export function normalizeGroup(name: string, def: GroupDef | undefined): ResolvedGroup | undefined {
  if (!def) return undefined;
  const members = Array.isArray(def) ? def : def.members;
  if (!members?.length) return undefined;
  return { name, members, strategy: !Array.isArray(def) && def.strategy === "rotate" ? "rotate" : "sequence" };
}

export interface CoreConfig {
  default_platform: string;
  platforms: Record<string, PlatformOverride>;
  model_groups?: Record<string, GroupDef>;
  dispatch_timeout_minutes: number;
  dispatch_retention_days?: number;
  restrictions?: RestrictionsConfig;
  require_model?: boolean;
  max_concurrent?: number;
  container?: ContainerConfig;
}

export interface CoreProjectConfig {
  model?: string;
  restrictions?: RestrictionsConfig;
  require_model?: boolean;
}

export const DEFAULT_CORE_CONFIG: CoreConfig = {
  default_platform: "claude",
  platforms: {},
  dispatch_timeout_minutes: 30,
  dispatch_retention_days: 14,
};

export const CORE_CONFIG_KEYS = ["default_platform", "platforms", "model_groups", "dispatch_timeout_minutes", "dispatch_retention_days", "restrictions", "require_model", "max_concurrent", "container"] as const;

export const configFilePath = () => process.env.SDLC_CONFIG ?? join(dataDir(), "config.json");

export function readConfigFile(): Record<string, any> | null {
  const file = configFilePath();
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
}

export function withCoreDefaults<T extends Partial<CoreConfig>>(user: T): CoreConfig & T {
  return { ...DEFAULT_CORE_CONFIG, ...user, platforms: { ...DEFAULT_CORE_CONFIG.platforms, ...(user.platforms ?? {}) } };
}

export function loadCoreConfig(): CoreConfig {
  const user = readConfigFile();
  if (!user) return DEFAULT_CORE_CONFIG;
  const own = Object.fromEntries(CORE_CONFIG_KEYS.filter((k) => user[k] !== undefined).map((k) => [k, user[k]]));
  return withCoreDefaults(own);
}
