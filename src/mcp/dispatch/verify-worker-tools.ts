import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { awaitHandover, checkpoint, requestHandover } from "../../plugins/sdlc/dispatch/verify-session.js";
import { run } from "./shared.js";

const POLL_MS = 50_000;

export function verifyWorkerEnv(env: NodeJS.ProcessEnv): { id: string; key: string } | null {
  const id = env.SDLC_VERIFY_DISPATCH_ID;
  const key = env.SDLC_VERIFY_KEY;
  return id && key ? { id, key } : null;
}

export async function pollHandover(session: { id: string; key: string }, a: { reason: string; handover?: number }, pollMs: number = POLL_MS) {
  const handover = a.handover ?? requestHandover(session.id, session.key, a.reason).handover;
  const r = await awaitHandover(session.id, session.key, handover, pollMs);
  return r.state === "still_waiting" ? { still_waiting: true, handover } : { ...r, handover };
}

export function registerVerifyWorkerTools(server: McpServer): void {
  const session = verifyWorkerEnv(process.env);
  if (!session) throw new Error("verify worker tools need SDLC_VERIFY_DISPATCH_ID and SDLC_VERIFY_KEY");

  server.tool(
    "verify_request_handover",
    "Ask the developer to do a manual step you cannot do (a login, an MFA code, a captcha). Give a short reason. Blocks up to 50 seconds: returns {state: done} when the developer finished, or {still_waiting: true}; then call it again with the same reason and the returned handover number until it returns done. If you call again without the number and with the same reason within 2 minutes after the developer finished that handover, it returns done for it; any other call opens a new handover. Do not touch the browser while waiting. Never type or guess credentials.",
    { reason: z.string(), handover: z.number().int().positive().optional() },
    (a) => run(() => pollHandover(session, a))
  );

  server.tool(
    "verify_checkpoint",
    "Call before each batch of browser actions. Returns {state: go} to continue, {state: still_paused} when the developer paused the session (call again), or {state: stop} when the session has ended (end your work). Blocks up to 50 seconds while paused.",
    {},
    () => run(() => checkpoint(session.id, session.key, POLL_MS))
  );
}
