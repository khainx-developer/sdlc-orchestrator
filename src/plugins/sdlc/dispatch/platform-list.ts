import { loadConfig } from "../../../config/config.js";
import { PLATFORMS } from "../../../ai-factory-core/client.js";

export function listPlatforms() {
  const cfg = loadConfig();
  return {
    default_platform: cfg.default_platform,
    built_in: Object.values(PLATFORMS).filter((p) => p.id !== "generic").map((p) => ({ id: p.id, label: p.label, command: p.command, enforces_read_only: p.enforcesReadOnly })),
    custom: Object.keys(cfg.platforms).filter((k) => !PLATFORMS[k]),
  };
}
