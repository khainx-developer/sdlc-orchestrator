import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { addProject, updateSetting, setFeatures, setModelGroup, checkModelGroup } from "../../config/config-edit.js";
import { loadConfig, projectConfig, featureState, ticketSource, TIERS } from "../../config/config.js";
import { DEFAULT_TIER_MODELS, SUGGESTED_PLATFORM_IDS } from "../../config/builtin-platforms.js";
import { detectTestCommand } from "../../plugins/sdlc/dispatch/runner.js";
import { isPlatformInstalled } from "../../ai-runtime-adapter/platforms/detect.js";
import { detectAuditCommand } from "../../plugins/sdlc/dispatch/security.js";
import { detectCiChecks, type GhRunner } from "../../plugins/sdlc/workflow/ci-detect.js";
import { terminalPrompter, type Prompter } from "../prompt.js";
import { fwd, optionOf } from "../args.js";
import { installFromArgs } from "./install.js";

interface Change { label: string; from: string; to: string; apply: () => void }
export interface SetupDeps { prompt: Prompter; detect?: (platformId: string) => boolean; gh?: GhRunner; log?: (s: string) => void; cwd?: string; runInstall?: (args: string[]) => number }

const show = (v: unknown) => (v === undefined || v === null || v === "" ? "(not set)" : Array.isArray(v) ? v.join(", ") || "(not set)" : String(v));

const hasGlobalDefaults = (cfg: ReturnType<typeof loadConfig>) => Object.keys(cfg.model_groups ?? {}).length > 0;

export async function setup(argv: string[], deps: SetupDeps): Promise<{ applied: number; cancelled: boolean }> {
  const { prompt: p } = deps;
  const log = deps.log ?? console.log;
  const changes: Change[] = [];
  const cfg = loadConfig();

  log("SDLC Orchestrator setup. Nothing is written until the end, when you confirm.\n");

  const given = optionOf(argv, "repo");
  const raw = given ?? (await p.ask("Which repo do you want to set up? (path)", fwd(deps.cwd ?? process.cwd())));
  const abs = resolve(raw);
  if (!existsSync(abs) || !statSync(abs).isDirectory()) { log(`Not a folder: ${fwd(abs)}`); return { applied: 0, cancelled: true }; }
  const root = fwd(abs);
  if (!existsSync(resolve(abs, ".git")) && !(await p.confirm("This folder has no .git. Tasks need a git repo for branches. Continue anyway?", false))) return { applied: 0, cancelled: true };
  const registered = !!cfg.projects && Object.keys(cfg.projects).some((k) => fwd(resolve(k)).toLowerCase() === root.toLowerCase());
  if (!registered) changes.push({ label: "register this repo", from: "not registered", to: root, apply: () => { addProject(root); } });
  const own = () => projectConfig(root);
  const set = (key: string, label: string, from: unknown, to: unknown) => {
    if (show(from) === show(to)) return;
    changes.push({ label, from: show(from), to: show(to), apply: () => { updateSetting(root, key, Array.isArray(to) ? to.join(",") : to); } });
  };

  if (!hasGlobalDefaults(cfg)) {
    log("\nFirst, the model tiers (once per machine, for every repo)");
    log("  A model group lists the same kind of model on several platforms. A session tries the first member; if it hits a usage limit, the next one takes over. The groups are small, medium and large. A small model assesses every task; the workflow then picks the tier for each session from that assessment, so no kind of work is tied to a model.");
    if (await p.confirm("Set up default model groups now?", true)) {
      const installed = SUGGESTED_PLATFORM_IDS.filter((id) => (deps.detect ?? isPlatformInstalled)(id));
      log(installed.length ? `  Found on this machine: ${installed.join(", ")}.` : "  Neither claude nor cursor-agent was found on this machine; type the members yourself.");
      const chosen: string[] = [];
      for (const role of TIERS) {
        const suggestion = installed.map((id) => `${id}:${DEFAULT_TIER_MODELS[role]}`).join(",");
        let members: string[] = [];
        for (let attempt = 0; attempt < 3; attempt++) {
          const typed = await p.ask(`Group for ${role} tier: platform:model members in the order to try, comma separated (type none to skip)`, suggestion);
          if (!typed || typed === "none") break;
          const specs = typed.split(",").map((s) => s.trim()).filter(Boolean);
          try { checkModelGroup(role, specs, cfg); members = specs; break; } catch (e: any) { log(`  ${e.message}`); }
        }
        if (!members.length) continue;
        chosen.push(role);
        changes.push({ label: `model group ${role}`, from: "(none)", to: members.join(" -> "), apply: () => { setModelGroup(role, members); } });
      }
      if (chosen.length) {
        log("  Every worker session needs a model: one with none is refused (require_model, on by default), so nothing runs on an unexpected CLI default.");
      }
    }
  }

  log("\nStep 1 of 5: the AI that does the work");
  log(`  Every session runs on the model group of the tier the assessment picks (small, medium or large). Without a group it runs on the default platform (${cfg.default_platform}, model ${cfg.platforms?.[cfg.default_platform]?.model ?? "its CLI default"}).`);

  const ticketNow = ticketSource(root);
  const tickets = await p.choose("Where do this repo's tickets live?", [
    { value: "jira", label: "Jira", help: "read through the Atlassian MCP server" }, { value: "github", label: "GitHub issues", help: "read with the gh CLI" },
  ], ticketNow);
  if (tickets !== ticketNow) set("ticket_source", "ticket_source", `${ticketNow}${own()?.ticket_source ? "" : " (default)"}`, tickets);

  log("\nStep 2 of 5: how tests run");
  const detected = detectTestCommand(root);
  const known = own()?.test_command;
  let test = known;
  if (known) test = await p.ask("Test command", known);
  else if (detected && (await p.confirm(`Detected the test command \`${detected}\`. Use it?`, true))) test = detected;
  else test = (await p.ask("Test command (Enter to leave it to auto-detection)", "")) || undefined;
  if (test) set("test_command", "test_command", known, test);

  log("\nStep 3 of 5: checks on coding sessions");
  const tf = await p.confirm("Write failing tests first and freeze them? (one extra session per task; best for bug fixes and logic)", own()?.tests_first ?? false);
  set("tests_first", "tests_first", own()?.tests_first ?? false, tf);
  const sc = await p.choose("What if a coding session changes files outside the plan?", [
    { value: "off", label: "off", help: "no check" }, { value: "warn", label: "warn", help: "report it (default)" }, { value: "fail", label: "fail", help: "refuse the result" },
  ], own()?.scope_check ?? cfg.scope_check ?? "warn");
  if (sc !== (own()?.scope_check ?? cfg.scope_check ?? "warn")) set("scope_check", "scope_check", own()?.scope_check ?? cfg.scope_check ?? "warn (default)", sc); // the default answered "yes, keep it" is no change
  const wt = await p.confirm("Give each task its own git worktree, so several stories can run in parallel?", own()?.worktree ?? false);
  set("worktree", "worktree", own()?.worktree ?? false, wt);
  if (wt) {
    const ws = await p.ask("Command to run once in each new worktree, e.g. npm ci (Enter for none)", own()?.worktree_setup ?? "");
    if (ws) set("worktree_setup", "worktree_setup", own()?.worktree_setup, ws);
  }
  const audit = detectAuditCommand(root);
  log(audit ? "  Before each AI review the dependency audit '" + audit + "' runs. Change it with: config set dependency_audit_command <cmd> (or none)." : "  No dependency audit was detected for this repo (set dependency_audit_command to add one).");
  const sa = await p.ask("Static analysis command to run before each AI review, e.g. semgrep --config auto --error (Enter for none)", own()?.static_analysis_command ?? "");
  if (sa && sa !== own()?.static_analysis_command) set("static_analysis_command", "static_analysis_command", own()?.static_analysis_command, sa);

  log("\nStep 4 of 5: pull request checks and review feedback");
  const feats: Record<string, boolean> = {};
  const ciOn = await p.confirm("Use the CI gate? (a task cannot be marked done until the PR's required checks pass)", featureState(root, "ci_gate").on);
  if (ciOn !== featureState(root, "ci_gate").on) feats.ci_gate = ciOn;
  if (ciOn) {
    let names: string[] = own()?.ci_required_checks ?? [];
    if (await p.confirm("Read the required checks from GitHub now? (uses your `gh` login, read only)", true)) {
      try {
        const d = await detectCiChecks(root, { gh: deps.gh });
        for (const n of d.notes) log(`  ${n}`);
        if (d.required.length) { log(`  GitHub requires on '${d.branch}': ${d.required.join(", ")}`); if (await p.confirm("Save these as the required checks?", true)) names = d.required; }
        else log(`  GitHub marks no check as required on '${d.branch}'.`);
      } catch (e: any) { log(`  ${e.message}`); }
    }
    if (!names.length) {
      const typed = await p.ask("Names of the checks that must pass, comma separated (e.g. build,SonarCloud Code Analysis; Enter to skip)", "");
      names = typed.split(",").map((s) => s.trim()).filter(Boolean);
    }
    if (names.length) set("ci_required_checks", "ci_required_checks", own()?.ci_required_checks, names);
  }
  const prOn = await p.confirm("Bring PR review comments (people and Copilot) and Sonar issues into the workflow? You choose what is fixed.", featureState(root, "pr_feedback").on);
  if (prOn !== featureState(root, "pr_feedback").on) feats.pr_feedback = prOn;
  if (prOn) {
    const a = await p.ask("GitHub logins whose comments may be approved directly, comma separated (Enter: every person is accepted)", (own()?.pr_feedback_authors ?? []).join(","));
    const list = a.split(",").map((s) => s.trim()).filter(Boolean);
    if (list.length) set("pr_feedback_authors", "pr_feedback_authors", own()?.pr_feedback_authors, list);
    log("  Sonar issues are read through a Sonar MCP server in your chat tool; nothing to set here.");
  }
  const dbOn = await p.confirm("Let the agent read your database structure (tables, columns, keys; never rows) through a database MCP server you run, so plans use real names? The server's login must be read-only; you approve every saved page.", featureState(root, "db_schema").on);
  if (dbOn !== featureState(root, "db_schema").on) feats.db_schema = dbOn;
  if (dbOn) log("  Add a database MCP server for SQL Server, Postgres or MySQL to your chat tool, with a read-only login. This tool never connects to the database.");
  const depOn = await p.confirm("Record and gate deploys (the repo's own GitHub Actions pipeline does the deploy; you approve the last environment)? Needs the CI gate.", featureState(root, "deploy").on);
  if (depOn !== featureState(root, "deploy").on) {
    const wfile = depOn ? (await p.ask("The GitHub Actions workflow file the agent runs to deploy (e.g. deploy.yml)", own()?.deploy_workflow ?? "")).trim() : "";
    if (depOn && !wfile) log("  No workflow given: deploy stays off. Set it later with config set deploy_workflow.");
    else {
      if (depOn) {
        set("deploy_workflow", "deploy_workflow", own()?.deploy_workflow, wfile);
        const envs = (await p.ask("Environments in order, comma separated (the last one needs your approval)", (own()?.deploy_environments ?? ["production"]).join(","))).split(",").map((s) => s.trim()).filter(Boolean);
        if (envs.length) set("deploy_environments", "deploy_environments", own()?.deploy_environments, envs);
        if (!(feats.ci_gate ?? featureState(root, "ci_gate").on)) { feats.ci_gate = true; log("  Deploy needs the CI gate, so it is turned on too."); }
      }
      feats.deploy = depOn;
    }
  }
  for (const [k, v] of Object.entries(feats)) changes.push({ label: `option ${k}`, from: featureState(root, k as any).on ? "on" : "off", to: v ? "on" : "off", apply: () => { setFeatures(root, { [k]: v }); } });

  log("\nStep 5 of 5: review");
  if (!changes.length) log("Everything you answered matches what is already set. Nothing to change.");
  else {
    log(`These ${changes.length} change(s) will be written for ${root}:`);
    for (const c of changes) log(`  ${c.label.padEnd(22)} ${c.from}  ->  ${c.to}`);
    if (!(await p.confirm("\nApply these changes?", false))) { log("Cancelled. Nothing was written."); return { applied: 0, cancelled: true }; }
    let n = 0;
    for (const c of changes) { try { c.apply(); n++; } catch (e: any) { log(`  not applied: ${c.label}: ${e.message}`); } }
    log(`Applied ${n} of ${changes.length}.`);
  }

  const target = await p.choose("\nInstall the orchestrator agent into a chat tool now? (writes to your home folder, not the repo)", [
    { value: "skip", label: "not now" }, { value: "copilot-cli", label: "GitHub Copilot CLI" }, { value: "claude", label: "Claude Code", help: "registers the MCP servers too" }, { value: "cursor", label: "Cursor" },
  ], "skip");
  if (target !== "skip") {
    const args = ["--target", target, "--repo", root];
    log(`  sdlc-orchestrator install ${args.join(" ")}`);
    if (await p.confirm("Run it?", true)) (deps.runInstall ?? installFromArgs)(args);
  }
  log(`\nDone. Check it with: sdlc-orchestrator config show --repo ${root}\nThen open a new chat, pick the sdlc-orchestrator agent and say: which repos and AI platforms are set up?`);
  return { applied: changes.length, cancelled: false };
}

export async function setupCommand(argv: string[]): Promise<void> {
  if (!process.stdin.isTTY) { console.error("setup asks questions, so it needs a terminal. Without one, use `config set`, `features set` and `repos add` (see --help)."); process.exitCode = 1; return; }
  const prompt = terminalPrompter();
  try { await setup(argv, { prompt }); } finally { prompt.close(); }
}
