import { createHash } from "node:crypto";
import { projectConfig } from "../../../config/config.js";
import { WorkflowError } from "../../../shared/errors.js";
import { AUTONOMOUS_PREFIX } from "./autonomy.js";
import { checkVerdict, evaluateChecks, redactCi, type CiCheckInput } from "./ci-gate.js";
import { requireFeature } from "./features.js";
import type { Workflow } from "./service.js";
import { now } from "../../../shared/values.js";

export const DEFAULT_ENVIRONMENTS = ["production"];
const COMMIT = /^[0-9a-f]{7,64}$/i;
const ACTIVE = "('proposed','approved','started')";

type State = "proposed" | "approved" | "started" | "passed" | "unverified" | "failed" | "cancelled";

interface Row {
  id: number; task_id: string; project_root: string; environment: string; commit_sha: string; kind: "deploy" | "rollback";
  payload_json: string; payload_hash: string; state: State; approved_by: string | null; approved_at: string | null;
  run_url: string | null; result_json: string | null; created_at: string; updated_at: string;
}

export interface DeployCheckInput { name: string; state: string; url?: string; output?: string }

export function environmentsFor(root: string): string[] {
  const list = projectConfig(root)?.deploy_environments?.map((e) => e.trim()).filter(Boolean);
  return list?.length ? list : DEFAULT_ENVIRONMENTS;
}

export function verifyChecksFor(root: string, environment: string): string[] {
  return (projectConfig(root)?.deploy_verify_checks ?? [])
    .map((c) => c.trim())
    .filter((c) => c.toLowerCase().startsWith(`${environment.toLowerCase()}:`))
    .map((c) => c.slice(environment.length + 1).trim())
    .filter(Boolean);
}

const hashOf = (payload: object) => createHash("sha256").update(JSON.stringify(payload)).digest("hex");

export class Deploys {
  constructor(private wf: Workflow) {}
  private get db() { return this.wf.db; }

  needsApproval(root: string, environment: string): boolean {
    const envs = environmentsFor(root);
    return environment === envs[envs.length - 1];
  }

  propose(task_id: string, environment: string, commit: string, kind: "deploy" | "rollback" = "deploy") {
    const t = this.wf.shape(this.wf.row(task_id));
    requireFeature(t.project_root, "deploy", { autonomous: t.autonomous });
    if (t.autonomous) throw new WorkflowError("an autonomous run never proposes a deploy: leave the task for the human");
    if (t.stage !== "done") throw new WorkflowError(`a deploy is proposed for a task that is done (the human merged the PR); task is in '${t.stage}'`);
    const envs = environmentsFor(t.project_root);
    if (!envs.includes(environment)) throw new WorkflowError(`environment '${environment}' is not one of this repo's deploy_environments (${envs.join(", ")})`);
    if (!COMMIT.test(commit.trim())) throw new WorkflowError("commit: expected the merge commit's hash (7 to 64 hex characters), read from GitHub");
    const sha = commit.trim().toLowerCase();
    const ci = this.wf.cycles.ciHistory(task_id).at(-1);
    if (ci?.action !== "passed" && ci?.action !== "waived") throw new WorkflowError(`no deploy before CI passed: the last CI result for this task is ${ci ? ci.action : "none"}. Read the PR's checks and call handle_ci_result, or the human waives the gate`);
    this.hotfixGuard(task_id, environment, envs);
    const idx = envs.indexOf(environment);
    const before = idx > 0 ? this.verified(t.project_root, envs[idx - 1], sha) : undefined;
    if (idx > 0 && !before) throw new WorkflowError(`${environment} needs ${envs[idx - 1]} verified for commit ${sha.slice(0, 12)} first: deploy there, then record its result with passing smoke checks`);
    const running = this.db.prepare(`SELECT id, task_id FROM deployments WHERE project_root=? AND environment=? AND state IN ('approved','started')`).get(t.project_root, environment) as { id: number; task_id: string } | undefined;
    if (running) throw new WorkflowError(`a deploy to ${environment} is already running (deploy ${running.id}, task ${running.task_id}); record its result first`);
    const review = this.db.prepare("SELECT verdict FROM review_cycles WHERE task_id=? ORDER BY id DESC LIMIT 1").get(task_id) as { verdict: string } | undefined;
    const payload = {
      environment, commit: sha, kind, pipeline: projectConfig(t.project_root)?.deploy_workflow ?? null,
      pr_number: t.linked_refs.pr_number ?? null, review_verdict: review?.verdict ?? null,
      previous_environment: idx > 0 ? { environment: envs[idx - 1], verified_commit: sha } : null,
    };
    const stamp = now();
    this.db.prepare("UPDATE deployments SET state='cancelled', updated_at=? WHERE task_id=? AND environment=? AND state IN ('proposed','approved')").run(stamp, task_id, environment);
    const approval = this.needsApproval(t.project_root, environment);
    const id = Number(this.db.prepare("INSERT INTO deployments (task_id,project_root,environment,commit_sha,kind,payload_json,payload_hash,state,approved_by,approved_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
      .run(task_id, t.project_root, environment, sha, kind, JSON.stringify(payload), hashOf(payload), approval ? "proposed" : "approved", approval ? null : "policy: not the last environment", approval ? null : stamp, stamp, stamp).lastInsertRowid);
    return {
      deploy_id: id, state: approval ? "proposed" : "approved", payload, needs_human_approval: approval,
      message: approval
        ? `Proposed, not started. Show the human the payload (environment, commit, pipeline, PR, review verdict) and ask. Only on their yes call approve_deploy(${id}, <their name>); a different commit needs a new proposal and a new approval.`
        : `${environment} is not the last environment, so no approval is needed. Trigger the pipeline, then call record_deploy_started(${id}, <run url>).`,
    };
  }

  approve(deploy_id: number, approved_by: string) {
    const r = this.row(deploy_id);
    this.guardHuman(r, approved_by);
    if (r.state !== "proposed") throw new WorkflowError(`deploy ${deploy_id} is ${r.state}; only a proposed deploy can be approved`);
    this.assertPayload(r);
    this.db.prepare("UPDATE deployments SET state='approved', approved_by=?, approved_at=?, updated_at=? WHERE id=?").run(approved_by.trim(), now(), now(), deploy_id);
    return { ok: true, deploy_id, state: "approved", message: `Approved for ${r.environment} at commit ${r.commit_sha.slice(0, 12)}. Trigger the pipeline through the GitHub server, then call record_deploy_started(${deploy_id}, <run url>). Nothing else is approved.` };
  }

  recordStarted(deploy_id: number, run_url: string) {
    const r = this.row(deploy_id);
    this.guardHuman(r);
    if (r.state !== "approved") throw new WorkflowError(`deploy ${deploy_id} is ${r.state}; a run is recorded only after the deploy is approved`);
    this.assertPayload(r);
    const url = redactCi(r.project_root, run_url.trim()).slice(0, 500);
    this.db.prepare("UPDATE deployments SET state='started', run_url=?, updated_at=? WHERE id=?").run(url, now(), deploy_id);
    return { ok: true, deploy_id, state: "started", run_url: url, message: "Recorded. When the run ends, read its state and the smoke checks and call record_deploy_result." };
  }

  recordResult(deploy_id: number, pipeline_state: string, checks: DeployCheckInput[] = []) {
    const r = this.row(deploy_id);
    this.guardHuman(r);
    if (r.state !== "started") throw new WorkflowError(`deploy ${deploy_id} is ${r.state}; a result is recorded for a deploy that was started`);
    const verdict = checkVerdict(pipeline_state);
    if (verdict === "pending" || verdict === "unknown") return { deploy_id, state: "started", pipeline: verdict === "unknown" ? "unrecognised, treated as pending" : "pending", message: "The pipeline has not finished. Nothing is stored. Check again when the human asks; do not poll in a loop." };
    const listed = verifyChecksFor(r.project_root, r.environment);
    const plain: CiCheckInput[] = checks.map((c) => ({ name: c.name, state: c.state, url: c.url, output: c.output }));
    const ev = evaluateChecks(plain, listed);
    let state: State;
    if (verdict === "fail") state = "failed";
    else if (!listed.length || !plain.length) state = "unverified";
    else if (ev.state === "no_required_checks") state = "passed";
    else if (ev.state === "failed") state = "failed";
    else if (ev.state === "pending") return { deploy_id, state: "started", smoke_checks: "pending", pending: ev.counted.filter((c) => c.verdict !== "pass").map((c) => redactCi(r.project_root, c.name)), message: "The pipeline passed, but the smoke checks are still running or unrecognised. Nothing is stored; report again when they settle." };
    else state = "passed";
    const missing = listed.filter((n) => !ev.counted.some((c) => c.name.trim().toLowerCase() === n.toLowerCase()));
    if (state === "passed" && missing.length) return { deploy_id, state: "started", smoke_checks: "missing", missing: missing.map((n) => redactCi(r.project_root, n)), message: "Some configured smoke checks were not reported. A deploy is verified only when every configured check passed: report them, or the human changes deploy_verify_checks." };
    const summary = { pipeline_state: redactCi(r.project_root, pipeline_state).slice(0, 80), checks: ev.counted.map((c) => ({ name: redactCi(r.project_root, c.name), verdict: c.verdict, output: c.output ? redactCi(r.project_root, c.output).slice(-1500) : undefined })) };
    this.db.prepare("UPDATE deployments SET state=?, result_json=?, updated_at=? WHERE id=?").run(state, JSON.stringify(summary), now(), deploy_id);
    const base = { deploy_id, state, environment: r.environment, commit: r.commit_sha, ...summary };
    if (state === "passed") return { ...base, message: `${r.environment} is verified for commit ${r.commit_sha.slice(0, 12)}.` };
    if (state === "unverified") return { ...base, message: `Deployed, but not verified: ${listed.length ? "no smoke check result was reported" : `no smoke checks are configured for ${r.environment} (deploy_verify_checks)`}. An unverified deploy never unlocks the next environment.` };
    return { ...base, rollback: r.kind === "deploy" ? this.offerRollback(r) : "a failed rollback is not rolled back again: tell the human", message: `The deploy to ${r.environment} failed. Nothing rolls back by itself.` };
  }

  list(project_root: string, task_id?: string) {
    requireFeature(project_root, "deploy");
    const rows = (task_id
      ? this.db.prepare("SELECT * FROM deployments WHERE project_root=? AND task_id=? ORDER BY id").all(project_root, task_id)
      : this.db.prepare("SELECT * FROM deployments WHERE project_root=? ORDER BY id DESC LIMIT 50").all(project_root)) as unknown as Row[];
    return { environments: environmentsFor(project_root), deploys: rows.map((r) => ({ deploy_id: r.id, task_id: r.task_id, environment: r.environment, commit: r.commit_sha, kind: r.kind, state: r.state, approved_by: r.approved_by, run_url: r.run_url, created_at: r.created_at })) };
  }

  private offerRollback(r: Row) {
    const last = this.db.prepare("SELECT commit_sha, task_id FROM deployments WHERE project_root=? AND environment=? AND state='passed' AND id<>? ORDER BY id DESC LIMIT 1").get(r.project_root, r.environment, r.id) as { commit_sha: string; task_id: string } | undefined;
    if (!last) return "no earlier verified commit is recorded for this environment: the human decides how to recover";
    try {
      const p = this.propose(last.task_id, r.environment, last.commit_sha, "rollback");
      return { proposed: true, deploy_id: p.deploy_id, to_commit: last.commit_sha, needs_human_approval: p.needs_human_approval };
    } catch (e: any) { return `a rollback to ${last.commit_sha.slice(0, 12)} could not be proposed: ${e.message}`; }
  }

  private hotfixGuard(task_id: string, environment: string, envs: string[]) {
    const bug = this.wf.bugs.view(task_id);
    if (!bug?.hotfix || environment !== envs[envs.length - 1]) return;
    if (bug.reproduction === "missing") throw new WorkflowError("hotfix: no reproduction test is recorded; a hotfix never skips it");
    const last = this.db.prepare("SELECT verdict FROM review_cycles WHERE task_id=? ORDER BY id DESC LIMIT 1").get(task_id) as { verdict: string } | undefined;
    if (last?.verdict !== "approve") throw new WorkflowError(`hotfix: the independent AI review has not approved the change (${last ? `last verdict: ${last.verdict}` : "no review yet"})`);
  }

  private verified(root: string, environment: string, commit: string) {
    return this.db.prepare("SELECT 1 FROM deployments WHERE project_root=? AND environment=? AND commit_sha=? AND state='passed'").get(root, environment, commit);
  }

  private guardHuman(r: Row, approved_by?: string) {
    requireFeature(r.project_root, "deploy");
    const t = this.wf.shape(this.wf.row(r.task_id));
    const run = this.db.prepare("SELECT 1 FROM autonomy_runs WHERE project_root=? AND status='active'").get(r.project_root);
    if (t.autonomous || run || approved_by?.startsWith(AUTONOMOUS_PREFIX)) throw new WorkflowError("an autonomous run never approves or records a deploy: wait for the human");
    if (approved_by !== undefined && approved_by.trim().length < 2) throw new WorkflowError("approved_by is the human's name");
  }

  private assertPayload(r: Row) {
    const p = JSON.parse(r.payload_json) as { pipeline: string | null };
    const current = projectConfig(r.project_root)?.deploy_workflow ?? null;
    if (hashOf(p) !== r.payload_hash || p.pipeline !== current) throw new WorkflowError(`the approved payload no longer matches (the pipeline is now ${current ?? "unset"}): propose the deploy again so the human sees the new one`);
  }

  private row(id: number): Row {
    const r = this.db.prepare("SELECT * FROM deployments WHERE id=?").get(id) as unknown as Row | undefined;
    if (!r) throw new WorkflowError(`no deploy ${id}`);
    return r;
  }
}
