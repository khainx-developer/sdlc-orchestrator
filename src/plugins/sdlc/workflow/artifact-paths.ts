import { join } from "node:path";
import { dataDir } from "../../../shared/paths.js";

export const ARTIFACTS_DIR = "artifacts";
export const artifactRel = (task_id: string, stage: string, version: number) => `${ARTIFACTS_DIR}/${task_id}/${stage}.v${version}.md`;
export const artifactAbs = (rel: string) => join(dataDir(), rel);
