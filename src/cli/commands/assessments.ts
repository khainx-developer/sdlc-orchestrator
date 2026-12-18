import { assessmentReport, formatAssessmentReport } from "../../plugins/sdlc/stores/assessment-store.js";
import { tierEvidenceReport, formatTierEvidence } from "../../plugins/sdlc/stores/tier-evidence.js";
import { stageEvidenceReport, formatStageEvidence } from "../../plugins/sdlc/stores/stage-evidence.js";
import { optionOf } from "../args.js";

export function assessmentsCommand(argv: string[]): void {
  const projectRoot = optionOf(argv, "repo");
  const json = argv.includes("--json");
  if (argv.includes("--by-stage")) {
    const ev = stageEvidenceReport({ projectRoot });
    console.log(json ? JSON.stringify(ev, null, 2) : formatStageEvidence(ev));
    return;
  }
  if (argv.includes("--by-tier")) {
    const ev = tierEvidenceReport({ projectRoot });
    console.log(json ? JSON.stringify(ev, null, 2) : formatTierEvidence(ev));
    return;
  }
  const rows = assessmentReport({ projectRoot });
  console.log(json ? JSON.stringify(rows, null, 2) : formatAssessmentReport(rows));
}
