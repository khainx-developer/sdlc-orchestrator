import { installHookSubscriber } from "./hook-subscriber.js";

export type { DispatchMeta } from "../stores/dispatch-store.js";
export type { SessionControl, SessionHooks, StartArgs } from "./start-args.js";
export { git, changedFiles, resolveBase, ensureBranch } from "./git.js";
export { startAgentDispatch } from "./start.js";
export { detectTestCommand, startTestDispatch } from "./test-dispatch.js";
export { stopStartCommand, cancelDispatch, getDispatch } from "./control.js";

installHookSubscriber();
