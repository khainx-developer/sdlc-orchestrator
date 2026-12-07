/** `reviews stats`: how often a human overrules an AI review approval. */
import { reviewStats, formatStats } from "../../stores/review-outcomes.js";
import { optionOf } from "../args.js";

export function reviewsCommand(argv: string[]): void {
  if (argv[1] !== "stats") {
    console.error("usage: reviews stats [--repo <path>] [--days N] [--json]   how often a human overruled an AI review approval (sent the task back after 'approve')");
    process.exit(1);
  }
  const days = optionOf(argv, "days");
  if (days !== undefined && (!Number.isFinite(Number(days)) || Number(days) < 0)) { console.error("--days must be a number >= 0"); process.exit(1); }
  const s = reviewStats({ projectRoot: optionOf(argv, "repo"), days: days !== undefined ? Number(days) : undefined });
  console.log(argv.includes("--json") ? JSON.stringify(s, null, 2) : formatStats(s));
}
