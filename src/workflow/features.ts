import { featureState, FEATURE_NEEDS, type FeatureOption } from "../config/config.js";
import { WorkflowError } from "./errors.js";

/**
 * The server's refusal for a tool that belongs to a lifecycle option (docs/lifecycle-design.md, Options). Call it first in any such
 * tool. It does not depend on the agent knowing which options are on. `autonomous` is a run started by `start_autonomous_run`:
 * those never use a write option, even when it is on.
 */
export class FeatureOffError extends WorkflowError {}

const WRITES: FeatureOption[] = ["confluence_push", "jira_write"];

export function requireFeature(project_root: string, option: FeatureOption, opts: { autonomous?: boolean } = {}): void {
  const s = featureState(project_root, option);
  if (!s.on) throw new FeatureOffError(`'${option}' is off for this repo (${FEATURE_NEEDS[option].help}). Ask the user to turn it on: sdlc-orchestrator features set ${option}=on --repo <path>`);
  if (s.missing.length) throw new FeatureOffError(`'${option}' is on but not ready: still needs ${s.missing.join(", ")}. Ask the user to set it with the CLI (sdlc-orchestrator atlassian set / features set).`);
  if (opts.autonomous && WRITES.includes(option)) throw new FeatureOffError(`'${option}' writes to a shared system and is never used in an autonomous run, even when it is on. Park the task for the human instead.`);
}
