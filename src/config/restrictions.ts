import { loadConfig, projectConfig } from "./config.js";
import { resolveRestrictions, type Restrictions } from "../ai-runtime-adapter/restrictions/restrictions.js";

export function restrictionsFor(root: string): Restrictions {
  return resolveRestrictions(loadConfig().restrictions, projectConfig(root)?.restrictions);
}
