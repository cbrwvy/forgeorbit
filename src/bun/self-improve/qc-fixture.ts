import type { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { FAKE_QC_REVIEW_PROMPT_MARKER, type QcVerdict } from "../../shared/task-quality-control.ts";

/** A stored review fixture with separate implementation and review records. Never launches a worker. */
export function seedReviewerFinding(db: Database, project: string, summary: string, options: {
  verdict?: QcVerdict;
  noFinding?: boolean;
  missingEvidence?: boolean;
  synthetic?: boolean;
  syntheticIdentity?: "review" | "implementation";
  interrupted?: boolean;
} = {}) {
  const id = randomUUID();
  const task = "task-" + id;
  const implementation = "implementation-" + id;
  const review = "review-" + id;
  const verdict = options.verdict ?? "CHANGES_REQUESTED";
  const at = Date.now();
  db.run(`INSERT INTO tasks (id,title,prompt,column,agent,workdir,created_at,updated_at)
          VALUES (?, 'Review fixture', 'Test the validation path', 'review', 'claude-code', ?, ?, ?)`, [task, project, at, at]);
  db.run(`INSERT INTO runs (id,task_id,agent,status,started_at,ended_at,exit_code,qc_review_id)
          VALUES (?,?,'claude-code','succeeded',?,?,0,NULL),(?,?,'claude-code',?,?,?,?,?)`,
    [implementation, task, at, at, review, task, options.interrupted ? "failed" : "succeeded", at, at, options.interrupted ? 1 : 0, id]);
  db.run(`INSERT INTO task_quality_reviews (
      id, task_id, project_path, round, status, verdict, summary, findings_json,
      reviewer_harness, reviewer_model, implementation_run_id, review_run_id, evidence_state,
      saved_task_json, requested_at, completed_at
    ) VALUES (?,?,?,1,'complete',?,?,?,'claude-code','haiku-4.5',?,?,?,'{}',?,?)`, [
    id, task, project, verdict, summary, JSON.stringify(options.noFinding ? [] : [{ severity: "blocker", text: summary }]),
    implementation, review, options.missingEvidence ? "missing-test" : "complete", at, at,
  ]);
  if (options.synthetic) {
    db.run("INSERT INTO run_events (run_id,stream,data,ts) VALUES (?,'user',?,?)", [review, FAKE_QC_REVIEW_PROMPT_MARKER + ":" + verdict, at]);
  }
  if (options.syntheticIdentity) {
    db.run("INSERT INTO run_events (run_id,stream,data,ts) VALUES (?,'status',?,?)", [
      options.syntheticIdentity === "review" ? review : implementation,
      JSON.stringify({ kind: "execution-identity", executionType: "synthetic" }), at,
    ]);
  }
  return id;
}
