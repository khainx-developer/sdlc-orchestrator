#!/usr/bin/env node
import "../bootstrap.js";
import { HELP } from "./help.js";

const argv = process.argv.slice(2);
const [cmd] = argv;

switch (cmd) {
  case "tasks": (await import("./commands/tasks.js")).tasksCommand(argv.slice(1)); break;
  case "advance": await (await import("./commands/advance.js")).advanceCommand(argv.slice(1)); break;
  case "dispatches": (await import("./commands/dispatches.js")).dispatchesCommand(argv); break;
  case "knowledge": (await import("./commands/knowledge.js")).knowledgeCommand(argv); break;
  case "mcp": (await import("./commands/mcp.js")).mcpCommand(argv.slice(1)); break;
  case "hooks": (await import("./commands/hooks.js")).hooksCommand(argv.slice(1)); break;
  case "features": (await import("./commands/lifecycle.js")).featuresCommand(argv.slice(1)); break;
  case "atlassian": (await import("./commands/lifecycle.js")).atlassianCommand(argv.slice(1)); break;
  case "docs": (await import("./commands/lifecycle.js")).docsCommand(argv.slice(1)); break;
  case "setup": await (await import("./commands/setup.js")).setupCommand(argv.slice(1)); break;
  case "ci": await (await import("./commands/ci.js")).ciCommand(argv.slice(1)); break;
  case "assessments": (await import("./commands/assessments.js")).assessmentsCommand(argv); break;
  case "reviews": (await import("./commands/reviews.js")).reviewsCommand(argv); break;
  case "evals": await (await import("./commands/evals.js")).evalsCommand(argv); break;
  case "autopilot": await (await import("./commands/autopilot.js")).autopilotCommand(argv); break;
  case "verify": process.exitCode = (await import("./commands/verify.js")).verifyCommand(argv.slice(1)); break;
  case "ui": await (await import("./commands/ui.js")).uiCommand(argv.slice(1)); break;
  case "repos": (await import("./commands/settings.js")).reposCommand(argv.slice(1)); break;
  case "model": (await import("./commands/settings.js")).modelCommand(argv.slice(1)); break;
  case "groups": (await import("./commands/settings.js")).groupsCommand(argv.slice(1)); break;
  case "branch": (await import("./commands/settings.js")).branchCommand(argv.slice(1)); break;
  case "tickets": (await import("./commands/settings.js")).ticketsCommand(argv.slice(1)); break;
  case "config": (await import("./commands/settings.js")).configCommand(argv.slice(1)); break;
  case "install":
    if (argv.includes("-h") || argv.includes("--help")) console.log(HELP);
    else (await import("./commands/install.js")).installCommand(argv);
    break;
  default:
    console.log(HELP);
    process.exitCode = argv.length === 0 ? 0 : 1;
}
process.exit(process.exitCode ?? 0);
