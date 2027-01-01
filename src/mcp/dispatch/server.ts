import "../../bootstrap.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadConfig } from "../../config/config.js";
import { pruneDispatchesKeepingRunUsage } from "../../plugins/sdlc/workflow/autonomy.js";
import { registerConfigTools } from "./config-tools.js";
import { registerKnowledgeTools } from "./knowledge-tools.js";
import { registerSessionTools } from "./session-tools.js";
import { registerVerifyWorkerTools, verifyWorkerEnv } from "./verify-worker-tools.js";
import { attempt } from "../../shared/attempt.js";

const server = new McpServer({ name: "dispatch", version: "0.1.0" });
registerConfigTools(server);
registerKnowledgeTools(server);
registerSessionTools(server);
if (verifyWorkerEnv(process.env)) registerVerifyWorkerTools(server);

attempt(() => { const d = loadConfig().dispatch_retention_days ?? 14; if (d > 0) pruneDispatchesKeepingRunUsage(d); });

await server.connect(new StdioServerTransport());
