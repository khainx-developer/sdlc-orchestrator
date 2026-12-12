import { readVerifyState, openHandover } from "../../plugins/sdlc/stores/verify-state.js";
import { redactSecrets } from "../../config/redact.js";
import { clearProfile, pauseVerify, resumeVerify, runningVerifySessions, signalHandoverDone } from "../../plugins/sdlc/dispatch/verify-session.js";
import { getDispatch } from "../../plugins/sdlc/dispatch/runner.js";
import { optionOf } from "../args.js";

const USAGE = `usage: verify done <dispatch-id> [--note "<text>"]
       verify pause <dispatch-id>
       verify resume <dispatch-id>
       verify status [<dispatch-id>]
       verify profile clear --repo <path>`;

const DEVELOPER = "developer";
const ID = /^d_[0-9a-f]{8}$/;

export const isInteractive = (): boolean => !!process.stdin.isTTY && !!process.stdout.isTTY;

function listRunning(): number {
  const running = runningVerifySessions();
  if (!running.length) { console.log("no running verify sessions"); return 0; }
  for (const m of running) {
    const s = readVerifyState(m.dispatch_id);
    const open = s ? openHandover(s) : null;
    console.log(`${m.dispatch_id}  ${m.task_id}  ${m.status}${s?.paused ? " (paused)" : ""}${open ? `  waiting: ${redactSecrets(open.reason).text}` : ""}`);
  }
  return 0;
}

function status(id: string | undefined): number {
  if (!id) return listRunning();
  if (!ID.test(id)) { console.error(USAGE); return 1; }
  const m = getDispatch(id);
  if (m.kind !== "verify") { console.error(`dispatch ${id} is not a verify session`); return 1; }
  const s = readVerifyState(id);
  const open = s ? openHandover(s) : null;
  console.log(`${id}  ${m.status}${s?.paused ? " (paused)" : ""}`);
  if (open) console.log(`waiting for you: ${redactSecrets(open.reason).text}\n  finish the step, then run: sdlc-orchestrator verify done ${id}`);
  if (s?.paused) console.log(`resume with: sdlc-orchestrator verify resume ${id}`);
  if (m.error) console.log(`error: ${m.error}`);
  return 0;
}

export function verifyCommand(argv: string[], tty: boolean = isInteractive()): number {
  const [sub, ...rest] = argv;
  try {
    if (sub === "status") return status(rest[0] && !rest[0].startsWith("--") ? rest[0] : undefined);
    if (sub !== "done" && sub !== "pause" && sub !== "resume" && !(sub === "profile" && rest[0] === "clear")) { console.error(USAGE); return 1; }
    if (!tty) { console.error(`verify ${sub} needs an interactive terminal: only the developer can do it, not a script or an AI agent.`); return 1; }
    if (sub === "profile") {
      const repo = optionOf(rest, "repo");
      if (!repo) { console.error("profile clear needs --repo <path>"); return 1; }
      const r = clearProfile(repo);
      console.log(r.cleared ? `verify browser profile cleared (${r.path})` : "no verify browser profile to clear");
      return 0;
    }
    const id = rest[0];
    if (!id || !ID.test(id)) { console.error(USAGE); return 1; }
    if (sub === "done") { signalHandoverDone(id, DEVELOPER, optionOf(rest, "note")); console.log(`handover finished; session ${id} continues.`); }
    else if (sub === "pause") { pauseVerify(id, DEVELOPER); console.log(`session ${id} paused at its next checkpoint. Resume with: sdlc-orchestrator verify resume ${id}`); }
    else { resumeVerify(id, DEVELOPER); console.log(`session ${id} resumed.`); }
    return 0;
  } catch (e: any) {
    console.error(redactSecrets(String(e?.message ?? e)).text);
    return 1;
  }
}
