import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { WorkflowError, ConflictError } from "../../../shared/errors.js";
import { extractAcceptanceCriteria } from "../../../shared/criteria.js";
import { readDispatchMeta, completedArtifact } from "../stores/dispatch-store.js";
import { readVerifyState, evidenceDir } from "../stores/verify-state.js";
import { checkVerification } from "../stores/verification-doc.js";
import { parseOpenQuestions, renderGuidance, applyAnswers, type Answer, type OpenQuestion } from "./questions.js";
import { artifactRel, artifactAbs } from "./artifact-paths.js";
import type { Workflow } from "./service.js";

const now = () => new Date().toISOString();
const j = (v: unknown) => (v === undefined ? null : JSON.stringify(v));
const p = (s: any) => (s ? JSON.parse(s) : null);

export class Artifacts {
  constructor(private wf: Workflow) {}

  recordArtifact(task_id: string, stage: string, content: string, input_refs?: object[], skill_version?: string, platform?: string) {
    if (stage === "verification") throw new WorkflowError("the verification stage is recorded only from a completed verify dispatch (record_stage_artifact with its dispatch_id)");
    return this.storeArtifact(task_id, stage, content, input_refs, skill_version, platform);
  }

  recordStageArtifact(task_id: string, stage: string, a: { dispatch_id?: string; content?: string; input_refs?: object[]; skill_version?: string; platform?: string }) {
    if ((a.content === undefined) === (a.dispatch_id === undefined)) throw new WorkflowError("give exactly one of content or dispatch_id");
    if (stage === "verification") {
      if (!a.dispatch_id) throw new WorkflowError("the verification stage is recorded from a completed verify dispatch: pass dispatch_id and omit content");
      return this.recordVerification(task_id, a.dispatch_id);
    }
    const src = a.dispatch_id ? completedArtifact(task_id, a.dispatch_id, stage) : { content: a.content!, skill_version: undefined, platform: undefined };
    return this.recordArtifact(task_id, stage, src.content, a.input_refs, a.skill_version ?? src.skill_version, a.platform ?? src.platform);
  }

  verifyContext(task_id: string): { criteria: string[]; requirement_version: number; autonomous: boolean } {
    const t = this.wf.shape(this.wf.row(task_id));
    const none = new WorkflowError("no requirement with acceptance criteria for this task");
    const latest = this.wf.db.prepare("SELECT MAX(version) AS v FROM stage_artifacts WHERE task_id=? AND stage='requirement'").get(task_id) as { v: number | null };
    if (!latest.v) throw none;
    const criteria = extractAcceptanceCriteria(this.getArtifact(task_id, "requirement", latest.v).content);
    if (!criteria.length) throw none;
    return { criteria, requirement_version: latest.v, autonomous: t.autonomous };
  }

  recordVerification(task_id: string, dispatch_id: string) {
    this.wf.row(task_id);
    let src: ReturnType<typeof completedArtifact>;
    try { src = completedArtifact(task_id, dispatch_id, "verification"); } catch (e: any) { throw new WorkflowError(e.message); }
    const ctx = this.verifyContext(task_id);
    const meta = readDispatchMeta(dispatch_id);
    const root = meta.verify?.evidence_dir ?? evidenceDir(task_id, dispatch_id);
    const check = checkVerification(src.content, ctx.criteria, root, readVerifyState(dispatch_id)?.handovers ?? []);
    if (!check.ok) throw new WorkflowError(`verification document invalid: ${check.problems.join("; ")}`);
    return this.storeArtifact(task_id, "verification", check.rebuilt!, [{ stage: "requirement", version: ctx.requirement_version }], src.skill_version, src.platform);
  }

  private storeArtifact(task_id: string, stage: string, content: string, input_refs?: object[], skill_version?: string, platform?: string) {
    const t = this.wf.shape(this.wf.row(task_id));
    if (stage !== "breakdown" && !this.wf.policy().stages.includes(stage)) throw new WorkflowError(`unknown stage '${stage}'`);
    const v =
      ((this.wf.db.prepare("SELECT MAX(version) AS v FROM stage_artifacts WHERE task_id=? AND stage=?").get(task_id, stage) as any).v ?? 0) + 1;
    const rel = artifactRel(task_id, stage, v);
    mkdirSync(dirname(artifactAbs(rel)), { recursive: true });
    writeFileSync(artifactAbs(rel), content);
    this.wf.db
      .prepare(
        "INSERT INTO stage_artifacts (task_id,stage,version,content,file,input_refs_json,skill_version,platform,created_at) VALUES (?,?,?,'',?,?,?,?,?)" // content stays '': databases created before artifacts were files still declare it NOT NULL
      )
      .run(task_id, stage, v, rel, j(input_refs), skill_version ?? null, platform ?? null, now());
    this.wf.db.prepare("INSERT INTO search_fts (kind,task_id,project_root,stage,text) VALUES ('artifact',?,?,?,?)").run(task_id, t.project_root, stage, content);
    return { task_id, stage, version: v, path: artifactAbs(rel) };
  }

  getArtifact(task_id: string, stage: string, version?: number) {
    const r = version
      ? this.wf.db.prepare("SELECT * FROM stage_artifacts WHERE task_id=? AND stage=? AND version=?").get(task_id, stage, version)
      : this.wf.db.prepare("SELECT * FROM stage_artifacts WHERE task_id=? AND stage=? ORDER BY version DESC LIMIT 1").get(task_id, stage);
    if (!r) throw new WorkflowError(`no '${stage}' artifact for ${task_id}`);
    const { input_refs_json, file, content: _legacy, ...a } = r as any;
    return { ...a, content: readFileSync(artifactAbs(file), "utf8"), path: artifactAbs(file), input_refs: p(input_refs_json) };
  }

  openQuestions(task_id: string, stage?: string) {
    const s = stage ?? this.wf.shape(this.wf.row(task_id)).stage;
    const a = this.getArtifact(task_id, s);
    const questions = parseOpenQuestions(a.content);
    return { task_id, stage: s, version: a.version, path: a.path, count: questions.length, questions, display: this.guidance(task_id, s, a.version, a.path, questions) };
  }

  answerQuestions(task_id: string, stage: string, answers: Answer[], accept_suggested: string[] = [], source = "mcp-answers", seen_version?: number) {
    const a = this.getArtifact(task_id, stage);
    if (seen_version !== undefined && a.version !== seen_version) throw new ConflictError(`the ${stage} document changed (v${seen_version} -> v${a.version}) since you read it; reload and answer against the new version`);
    const r = applyAnswers(a.content, answers, accept_suggested);
    const rec = this.recordArtifact(task_id, stage, r.markdown, [{ stage, version: a.version }], undefined, source);
    const recorded = `Recorded ${r.decided.map((d) => d.id).join(", ")} as decisions in ${stage} v${rec.version}.`;
    return { ...rec, decided: r.decided, remaining_count: r.remaining.length, remaining: r.remaining, display: this.guidance(task_id, stage, rec.version, rec.path, r.remaining, recorded) };
  }

  private guidance(task_id: string, stage: string, version: number, path: string, qs: OpenQuestion[], recorded?: string) {
    const stages = this.wf.policy().stages;
    return renderGuidance({ task_id, stage, version, path, qs, nextStage: stages[stages.indexOf(stage) + 1], recorded });
  }

  artifactVersions(task_id: string, stage: string) {
    this.wf.row(task_id);
    return this.wf.db.prepare("SELECT version, created_at, skill_version, platform FROM stage_artifacts WHERE task_id=? AND stage=? ORDER BY version").all(task_id, stage) as { version: number; created_at: string; skill_version: string | null; platform: string | null }[];
  }
}
