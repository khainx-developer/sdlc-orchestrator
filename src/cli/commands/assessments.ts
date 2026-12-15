import { assessmentReport, formatAssessmentReport } from "../../plugins/sdlc/stores/assessment-store.js";
import { optionOf } from "../args.js";

export function assessmentsCommand(argv: string[]): void {
  const rows = assessmentReport({ projectRoot: optionOf(argv, "repo") });
  console.log(argv.includes("--json") ? JSON.stringify(rows, null, 2) : formatAssessmentReport(rows));
}
