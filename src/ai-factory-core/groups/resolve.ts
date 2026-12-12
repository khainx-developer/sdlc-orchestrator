import { loadCoreConfig, normalizeGroup, type GroupMember } from "../config/core-config.js";
import { rotatedOrder } from "./rotation.js";

export function groupOrder(name: string): GroupMember[] {
  const group = normalizeGroup(name, loadCoreConfig().model_groups?.[name]);
  if (!group) throw new Error(`unknown model group '${name}'`);
  return rotatedOrder(group.name, group.strategy, group.members);
}
