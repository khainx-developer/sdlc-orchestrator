import { addHook, listHooks, removeHook } from "../../config/config-edit.js";
import { HOOK_EVENTS, BLOCKING_HOOK_EVENTS } from "../../config/config.js";
import { hookLog } from "../../plugins/sdlc/stores/hooks.js";
import { optionOf } from "../args.js";

const USAGE = `usage: hooks list [--repo <path>]
       hooks add <name> --event <${HOOK_EVENTS.join("|")}> --command "<cmd>" [--repo <path>] [--stage a,b] [--tool a,b] [--timeout N]
       hooks remove <name> [--repo <path>]
       hooks log [--tail N]`;

function fail(msg: string): never { console.error(msg); process.exit(1); }

export function hooksCommand(a: string[]): void {
  const [sub, ...rest] = a;
  const repo = optionOf(rest, "repo");
  if (rest.includes("--repo") && !repo) fail("--repo needs a path");
  try {
    if (sub === "list") {
      const groups = listHooks(repo);
      const any = groups.some((g) => g.hooks.length);
      for (const g of groups) for (const h of g.hooks)
        console.log(`${g.scope}: ${h.name}  ${h.event}${BLOCKING_HOOK_EVENTS.includes(h.event) ? " (can refuse)" : ""}${h.stages?.length ? `  stages=${h.stages.join(",")}` : ""}${h.tools?.length ? `  tools=${h.tools.join(",")}` : ""}${h.timeout_seconds ? `  timeout=${h.timeout_seconds}s` : ""}\n    ${h.command}`);
      if (!any) console.log("(no hooks)");
    } else if (sub === "add") {
      const name = rest[0] && !rest[0].startsWith("--") ? rest[0] : undefined;
      const event = optionOf(rest, "event"), command = optionOf(rest, "command");
      if (!name || !event || !command) fail(USAGE);
      const stage = optionOf(rest, "stage"), tool = optionOf(rest, "tool"), timeout = optionOf(rest, "timeout");
      const r = addHook(repo, { name, event, command, stages: stage?.split(",").map((s) => s.trim()).filter(Boolean), tools: tool?.split(",").map((s) => s.trim()).filter(Boolean), timeout_seconds: timeout !== undefined ? Number(timeout) : undefined });
      console.log(`${r.scope}: hook '${r.hook.name}' added on ${r.hook.event}. It applies from the next event.`);
    } else if (sub === "remove") {
      if (!rest[0] || rest[0].startsWith("--")) fail(USAGE);
      const r = removeHook(repo, rest[0]);
      console.log(r.removed ? `${r.scope}: hook '${rest[0]}' removed.` : `${r.scope}: no hook named '${rest[0]}'.`);
    } else if (sub === "log") {
      const n = optionOf(rest, "tail");
      for (const e of hookLog(n ? Number(n) : 20) as any[]) console.log(`${e.at}  ${e.ok ? "ok  " : "FAIL"}  ${e.name}  ${e.event}  task=${e.task_id ?? "-"}  exit=${e.exit_code ?? "-"}  ${e.ms} ms${e.output ? `\n    ${String(e.output).replace(/\s*\n\s*/g, " | ")}` : ""}`);
    } else fail(USAGE);
  } catch (e: any) { fail(e.message); }
}
