import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { wf } from "./shared.js";
import { registerTaskTools } from "./task-tools.js";
import { registerDocumentTools } from "./document-tools.js";
import { registerGateTools } from "./gate-tools.js";
import { registerMemoryTools } from "./memory-tools.js";
import { registerDecisionTools } from "./decision-tools.js";
import { registerAutonomyTools } from "./autonomy-tools.js";
import { registerPrFeedbackTools } from "./pr-feedback-tools.js";
import { registerBugTools } from "./bug-tools.js";
import { registerDbSchemaTools } from "./db-schema-tools.js";
import { registerDeployTools } from "./deploy-tools.js";
import { registerEngineTools } from "./engine-tools.js";

try { wf.backup(); } catch (e) { console.error("backup failed:", e); }

const server = new McpServer({ name: "workflow-state", version: "0.1.0" });
registerTaskTools(server);
registerDocumentTools(server);
registerGateTools(server);
registerMemoryTools(server);
registerDecisionTools(server);
registerAutonomyTools(server);
registerPrFeedbackTools(server);
registerBugTools(server);
registerDbSchemaTools(server);
registerDeployTools(server);
registerEngineTools(server);

await server.connect(new StdioServerTransport());
