import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { loadConfig } from "../../config/config.js";
import { describeConfig } from "../../config/config-edit.js";
import { withMaskedMcp } from "../../config/project-mcp.js";
import { listPlatforms } from "../../plugins/sdlc/dispatch/platform-list.js";
import { run } from "./shared.js";

export function registerConfigTools(server: McpServer): void {
  server.tool(
    "list_projects", "Repos registered in the global config (sdlc-orchestrator repos / install --repo), with per-repo overrides. Use to let the user pick a repo.", {},
    () => run(() => Object.entries(loadConfig().projects ?? {}).map(([root, o]) => ({ project_root: root, name: root.split(/[\/]/).filter(Boolean).pop(), ...withMaskedMcp(o) })))
  );
  
  server.tool(
    "get_config", "Everything configured in config.json: global settings, platforms, every registered project with its settings, and the list of settings the user can change with the CLI (`project_settings`). Pass project_root for one project. Read-only: to change a setting, tell the user the `sdlc-orchestrator config set` command.",
    { project_root: z.string().optional() },
    (a) => run(() => describeConfig(a.project_root))
  );
  
  server.tool(
    "list_platforms", "AI platforms available for dispatch and and the default one.", {},
    () => run(() => listPlatforms())
  );
}
