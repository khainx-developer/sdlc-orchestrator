/** `ci detect`: save the checks GitHub requires on a repo's base branch as `ci_required_checks`. Read-only against GitHub; edits config only here, never from the chat agent. */
import { resolve } from "node:path";
import { detectCiChecks } from "../../workflow/ci-detect.js";
import { updateSetting } from "../../config/config-edit.js";
import { ciRequiredChecks, featureState } from "../../config/config.js";
import { optionOf, fwd } from "../args.js";

const USAGE = "usage: ci detect --repo <path> [--branch <base branch>] [--pr <number>] [--dry-run]";
function fail(msg: string): never { console.error(msg); process.exit(1); }

export async function ciCommand(a: string[]): Promise<void> {
  const [sub, ...rest] = a;
  if (sub !== "detect") fail(USAGE);
  const repo = optionOf(rest, "repo");
  if (!repo) fail(`--repo needs a path\n${USAGE}`);
  const prArg = optionOf(rest, "pr");
  const pr = prArg ? Number(prArg) : undefined;
  if (prArg && (!Number.isInteger(pr) || pr! <= 0)) fail("--pr needs a pull request number");
  const root = fwd(resolve(repo));
  let d;
  try { d = await detectCiChecks(root, { branch: optionOf(rest, "branch"), pr }); }
  catch (e: any) { fail(e.message); }
  console.log(`${d.slug}, base branch '${d.branch}'`);
  for (const n of d.notes) console.log(`  ${n}`);
  const before = ciRequiredChecks(root);
  if (d.required.length) {
    console.log(`GitHub requires: ${d.required.join(", ")}`);
    if (rest.includes("--dry-run")) console.log("dry run: nothing saved");
    else {
      updateSetting(root, "ci_required_checks", d.required.join(","));
      console.log(`saved ci_required_checks${before.length ? ` (was: ${before.join(", ")})` : ""}`);
    }
    console.log("The CI gate uses GitHub's own required flag first; this saved list is the fallback when a PR's checks do not carry it.");
  } else {
    console.log(`GitHub marks no check as required on '${d.branch}', so there is nothing to save.`);
    if (d.pr_checks?.length) console.log(`Checks on PR #${pr}: ${d.pr_checks.map((c) => `${c.name} (${c.bucket})`).join(", ")}\nPick the ones that must pass: sdlc-orchestrator config set ci_required_checks "<name>,<name>" --repo ${root}`);
    else console.log(`Pass a PR to see its checks: ci detect --repo ${root} --pr <number>. Or turn on branch protection with required checks on GitHub.`);
  }
  if (!featureState(root, "ci_gate").on) console.log(`ci_gate is off for this repo: sdlc-orchestrator features set ci_gate=on --repo ${root}`);
}
