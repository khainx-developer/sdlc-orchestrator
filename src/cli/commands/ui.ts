/** `ui [--port N] [--open] [--read-only]`: the local dashboard. Reads go through a read-only connection; approving and answering (unless --read-only) go through a separate writable one. */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { userInfo } from "node:os";
import { dataDir } from "../../shared/paths.js";
import { Workflow } from "../../workflow/service.js";
import { createUiServer } from "../../ui/server.js";
import { optionOf } from "../args.js";

export async function uiCommand(argv: string[]): Promise<void> {
  const file = join(dataDir(), "workflow.db");
  if (!existsSync(file)) { console.error(`No workflow data yet (${file} does not exist). Start a task from the chat first.`); process.exitCode = 1; return; }
  const port = Number(optionOf(argv, "port") ?? 0);
  if (!Number.isInteger(port) || port < 0 || port > 65535) { console.error("--port must be a number from 0 to 65535 (0 picks a free port)"); process.exitCode = 1; return; }
  let writer: Workflow | undefined;
  const actions = argv.includes("--read-only") ? undefined : { token: randomBytes(24).toString("hex"), user: userInfo().username, open: () => (writer ??= new Workflow(file)) };
  const server = createUiServer(new Workflow(file, { readOnly: true }), actions);
  await new Promise<void>((ok, fail) => { server.once("error", fail); server.listen(port, "127.0.0.1", ok); });
  const addr = server.address();
  const url = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : port}/`;
  // the token rides in the fragment: the browser keeps it to itself and never sends it to a server or a log
  const link = actions ? `${url}#token=${actions.token}` : url;
  console.log(`Dashboard (${actions ? "you can approve and answer questions here" : "read-only"}) at ${link}\nPress Ctrl+C to stop.`);
  if (argv.includes("--open")) {
    if (process.platform === "win32") execFile("cmd", ["/c", "start", "", link]);
    else execFile(process.platform === "darwin" ? "open" : "xdg-open", [link]);
  }
  process.once("SIGINT", () => server.close());
  await new Promise<void>((done) => server.once("close", done));
}
