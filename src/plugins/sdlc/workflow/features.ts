import { featureState, FEATURE_NEEDS, type FeatureOption } from "../../../config/config.js";
import { WorkflowError } from "../../../shared/errors.js";

export class FeatureOffError extends WorkflowError {}

const WRITES: FeatureOption[] = ["confluence_push", "jira_write"];

export function requireFeature(project_root: string, option: FeatureOption, opts: { autonomous?: boolean } = {}): void {
  const s = featureState(project_root, option);
  if (!s.on) throw new FeatureOffError(`'${option}' is off for this repo (${FEATURE_NEEDS[option].help}). Ask the user to turn it on: sdlc-orchestrator features set ${option}=on --repo <path>`);
  if (s.missing.length) throw new FeatureOffError(`'${option}' is on but not ready: still needs ${s.missing.join(", ")}. Ask the user to set it with the CLI (sdlc-orchestrator atlassian set / features set).`);
  if (opts.autonomous && WRITES.includes(option)) throw new FeatureOffError(`'${option}' writes to a shared system and is never used in an autonomous run, even when it is on. Park the task for the human instead.`);
}
