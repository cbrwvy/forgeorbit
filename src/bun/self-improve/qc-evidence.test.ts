import { afterAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { seedReviewerFinding } from "./qc-fixture.ts";
import { migrate } from "../migrate.ts";
import { migrations } from "../migrations/index.ts";
import { parseQcState } from "../../shared/task-quality-control.ts";

const root = mkdtempSync(join(tmpdir(), "qc-observations-"));
process.env.AGETOR_DATA_DIR = process.env.FORGEORBIT_DATA_DIR = root;
process.env.FORGEORBIT_EMBEDDING_MODEL_ROOT = join(root, "absent");
const { db, projects, taskQualityReviews: reviews, runs, tasks } = await import("../db.ts");
const { settleQcReviewRun } = await import("../task-quality-control-settle.ts");
const engine = await import("./engine.ts");
const { relinkProject } = await import("../project-relink.ts");
const summary = "Validation unavailable. The test fixture was offline. No code finding.";
const projectPath = join(root, "project");
mkdirSync(projectPath);
projects.upsert(projectPath, "Review fixture");
const discover = () => engine.discoverImprovementCandidates();
const drafts = () => db.query<{ title: string; content: string; provenance_json: string }, []>(
  "SELECT title,content,provenance_json FROM brain_extraction_candidates WHERE source_event_id LIKE 'qc-pattern:%'",
).all();

afterAll(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

test("017 missing verdict blocks without turning a summary into a developer finding", async () => {
  expect(engine.selfImprovementStatus().control.enabled).toBe(false);
  expect(discover).toThrow(/off/);
  engine.setImprovementControl({ enabled: true });
  for (const id of ["one", "two"]) {
    const at = Date.now();
    const taskId = "task-" + id;
    const runId = "review-" + id;
    const saved = { prompt: "Review a small fixture.", model: "haiku-4.5", mode: "ask", agent: "claude-code", effort: null, fast: false, maxMode: false, agentProfileId: null, agentProfile: null };
    db.run(`INSERT INTO tasks (id,title,prompt,column,agent,workdir,created_at,updated_at) VALUES (?,?,?,'review','claude-code',?,?,?)`,
      [taskId, "Fixture", saved.prompt, projectPath, at, at]);
    const implementation = "implementation-" + id;
    db.run("INSERT INTO runs (id,task_id,agent,status,started_at,ended_at,exit_code) VALUES (?,?,'claude-code','succeeded',?,?,0)", [implementation, taskId, at, at]);
    reviews.insert({ id, taskId, projectPath, round: 1, status: "pending", findings: [], reviewerEmployeeId: null, reviewerRoleSlug: "reviewer",
      reviewerHarness: "claude-code", reviewerModel: "haiku-4.5", reviewerProfileId: null, implementationRunId: implementation,
      savedTaskJson: JSON.stringify(saved), requestedAt: at });
    reviews.markRunning(id, at);
    db.run("INSERT INTO runs (id,task_id,agent,status,started_at,ended_at,exit_code) VALUES (?,?,'claude-code','succeeded',?,?,0)", [runId, taskId, at, at]);
    reviews.linkReviewRun(id, runId);
    tasks.update(taskId, { runId });
    tasks.setQcState(taskId, { ...parseQcState(null), activeReviewId: id });
    runs.appendEvent(runId, "assistant", "<qc_summary>" + summary + "</qc_summary>");
    await settleQcReviewRun(runId, "succeeded");
    expect(reviews.get(id)?.verdict).toBe("BLOCKED");
    expect(tasks.get(taskId)?.column).not.toBe("done");
    expect(discover()).toHaveLength(0);
  }
  expect(drafts()).toHaveLength(0);
});

for (const [label, options] of [
  ["explicitly blocked", { verdict: "BLOCKED" }],
  ["summary only", { noFinding: true }],
  ["missing evidence", { missingEvidence: true }],
  ["synthetic", { synthetic: true }],
  ["synthetic review receipt", { syntheticIdentity: "review" }],
  ["synthetic implementation receipt", { syntheticIdentity: "implementation" }],
  ["interrupted", { interrupted: true }],
] as const) {
  test("017 ignores " + label + " pairs", () => {
    engine.setImprovementControl({ enabled: true });
    for (let n = 0; n < 2; n++) {
      seedReviewerFinding(db, projectPath, summary, options);
      expect(discover()).toHaveLength(0);
    }
    expect(drafts()).toHaveLength(0);
  });
}

test("017 attributable findings support a hypothesis but never claim checker measurements", () => {
  engine.setImprovementControl({ enabled: true });
  const action = "Developer missed a required validation step in the parser";
  seedReviewerFinding(db, projectPath, action);
  expect(discover()).toHaveLength(0);
  expect(engine.answerImprovementQuestion("most-qc-issues")).toBe("No repeated reviewer findings are stored.");
  seedReviewerFinding(db, projectPath, action);
  const [proposal] = discover();
  expect(engine.answerImprovementQuestion("most-qc-issues"))
    .toBe("developer has 2 matching reviewer findings. They await independent confirmation.");
  expect(proposal?.role).toBe("developer");
  expect(proposal?.evidence).toHaveLength(2);
  for (const item of proposal!.evidence) expect(item).toMatchObject({ source: "qc-review", verified: false, kind: "reviewer-finding" });
  expect(drafts()).toHaveLength(2);
  for (const draft of drafts()) {
    expect(JSON.parse(draft.provenance_json)).toMatchObject({ verified: false, establishedFact: false });
    expect(draft.title + draft.content).not.toMatch(/verified|measured|independent checker/i);
  }
  expect(engine.prepareImprovementCandidate(proposal!.id).proposedVersion).toBe(2);
  expect(engine.rejectImprovementCandidate(proposal!.id).status).toBe("rejected");
  expect(discover()).toHaveLength(0);
  for (let i = 0; i < 2; i++) seedReviewerFinding(db, projectPath, "Developer skipped required validation in the next module");
  const [next] = discover();
  for (const heldOut of [false, true]) {
    engine.registerImprovementFixture({
      name: heldOut ? "held" : "train", role: "developer", projectPath, heldOut, fingerprint: "validation",
      mustInclude: ["Required validation step"], mustNotInclude: ["shortcut"],
    });
  }
  expect(engine.prepareImprovementCandidate(next!.id).proposedVersion).toBe(3);
  expect(engine.evaluateImprovementCandidate(next!.id, { provider: "fake", model: "fake-driver" }).decision).toBe("pass");
  expect(engine.approveImprovementCandidate(next!.id, "owner").status).toBe("approved");
  expect(engine.activateImprovementCandidate(next!.id, { actor: "owner" }).status).toBe("monitoring");
  expect(engine.activeImprovementSnapshot({ projectPath, role: "developer" }).versions.map(row => row.version)).toEqual([3]);
  const target = realpathSync(mkdtempSync(join(tmpdir(), "qc-guidance-")));
  try {
    expect(() => relinkProject({ oldPath: projectPath, newPath: target }, { db, dataDir: root })).toThrow(/improvement/i);
    expect(projects.get(projectPath)).not.toBeNull();
    expect(projects.get(target)).toBeNull();
  } finally {
    rmSync(target, { recursive: true });
  }
  expect(engine.rollbackImprovementCandidate(next!.id, "Fixture rollback").status).toBe("rolled_back");
  expect(engine.activeImprovementSnapshot({ projectPath, role: "developer" }).versions).toHaveLength(0);
  expect(db.query("PRAGMA foreign_key_check").all()).toHaveLength(0);
});

test("160 corrects exact importer signatures once and preserves other measurements and owner edits", () => {
  const app = new Database(":memory:");
  try {
    migrate(app, migrations.slice(0, migrations.findIndex(m => m.id === "160_qc_observation_origin")));
    for (const id of ["legacy", "edited", "approved", "checker", "long", "long-edit"]) {
      const text = id.startsWith("long") ? "😀" + "x".repeat(2100) : summary;
      const original = ("Measured record: " + text).slice(0, 2000);
      app.run(`INSERT INTO improvement_observations (id,role,project_path,fingerprint,summary,verified,synthetic,origin,source,source_id,evidence_json,created_at)
        VALUES (?,'developer','/fixture','summary',?,1,0,'production',?,?,?,1)`, [
        id, text, id === "checker" ? "practical-test" : "qc-review", id, JSON.stringify({ reviewId: id, verdict: "BLOCKED" }),
      ]);
      const provenance = JSON.stringify({
        source: "self-improvement", verified: true, establishedFact: true,
        note: "Stored metrics from the independent checker. This is not a model self-assessment.",
      });
      app.run(`INSERT INTO brain_extraction_candidates (
        id,status,source_event_kind,source_event_id,source_record_ids_json,scope_kind,scope_id,title,kind,content,confidence,
        extraction_method,provenance_json,quality_json,related_memory_ids_json,created_at,updated_at)
        VALUES (?,?,'head_decision',?,'[]','project','/fixture','Verified QC failure pattern','observation',?,0.8,'self-improvement',?,'{}','[]',1,1)`, [
        id, id === "approved" ? "approved" : "candidate", "qc-pattern:" + id, id === "edited" ? "Saved owner changes" : id === "long-edit" ? original.slice(0, -1) + "!" : original, provenance,
      ]);
    }
    migrate(app, migrations);
    expect(migrate(app, migrations)).toEqual([]);
    expect(app.query("SELECT id FROM improvement_observations WHERE verified=1").all()).toEqual([{ id: "checker" }]);
    expect(app.query("SELECT id FROM brain_extraction_candidates WHERE title='Reviewer observation' ORDER BY id").all()).toEqual([{ id: "legacy" }, { id: "long" }]);
    expect(app.query("SELECT content FROM brain_extraction_candidates WHERE id='edited'").get()).toEqual({ content: "Saved owner changes" });
  } finally {
    app.close();
  }
});

test("historical reviews cannot seed new guidance in a reused project path", () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "qc-scope-")));
  const oldPath = join(base, "before"), newPath = join(base, "after");
  try {
    mkdirSync(oldPath);
    projects.upsert(oldPath, "Before");
    const review = seedReviewerFinding(db, oldPath, "Skipped an important input check");
    renameSync(oldPath, newPath);
    relinkProject({ oldPath, newPath }, { db, dataDir: root });
    mkdirSync(oldPath);
    projects.upsert(oldPath, "Unrelated");
    engine.setImprovementControl({ enabled: true });
    discover();
    expect(db.query("SELECT id FROM improvement_observations WHERE source_id=? AND project_path=?").all(review, oldPath)).toEqual([]);
    expect(db.query("SELECT id FROM brain_extraction_candidates WHERE source_event_id=? AND scope_id=?").all("qc-pattern:" + review, oldPath)).toEqual([]);
    expect(reviews.get(review)?.projectPath).toBe(oldPath);
  } finally {
    rmSync(base, { recursive: true });
  }
});

test("previously imported evidence and private fixtures stay separate after path reuse", async () => {
  const { improvementStore } = await import("./store.ts");
  const base = realpathSync(mkdtempSync(join(tmpdir(), "qc-imported-")));
  const oldPath = join(base, "before"), newPath = join(base, "after");
  const action = "Developer skipped validation for an imported parameter";
  try {
    mkdirSync(oldPath);
    projects.upsert(oldPath, "Before");
    engine.setImprovementControl({ enabled: true });
    const review = seedReviewerFinding(db, oldPath, action);
    discover();
    const fixture = improvementStore.insertFixture({
      role: "developer", projectPath: oldPath, heldOut: true, name: "private",
      mustInclude: ["parameter"], mustNotInclude: [], fingerprint: action, createdAt: Date.now(),
    });
    renameSync(oldPath, newPath);
    relinkProject({ oldPath, newPath }, { db, dataDir: root });
    mkdirSync(oldPath);
    projects.upsert(oldPath, "Unrelated");
    seedReviewerFinding(db, oldPath, action);
    expect(discover().filter(row => row.projectPath === oldPath)).toEqual([]);
    expect(improvementStore.fixturesFor("developer", oldPath).map(row => row.id)).not.toContain(fixture);
    expect(improvementStore.fixturesFor("developer", newPath).map(row => row.id)).toContain(fixture);
    expect(db.query("SELECT project_path FROM improvement_observations WHERE source_id=?").get(review)).toEqual({ project_path: oldPath });
  } finally {
    rmSync(base, { recursive: true });
  }
});
