import { repoSettings, verifySettingsView, e2eSettings, featureStates, ticketSource, tierGroups, tiersWithoutModel, projectConfig } from "../../../config/config.js";
import { maskMcpServers } from "../../../config/project-mcp.js";

export function repoSettingsView(project_root: string) {
  const e2e = e2eSettings(project_root);
  return {
    ...repoSettings(project_root),
    verify: verifySettingsView(project_root),
    model_tiers: tierGroups(),
    tiers_without_model: tiersWithoutModel(),
    features: featureStates(project_root),
    ticket_source: ticketSource(project_root),
    mcp_servers: Object.entries(maskMcpServers(projectConfig(project_root)?.mcp_servers ?? {})).map(([name, s]) => ({ name, transport: s.transport, sessions: s.sessions ?? "all", tools: s.tools ?? "all", use: s.use ?? null })),
    e2e_ready: !!e2e.command && e2e.paths.length > 0,
  };
}
