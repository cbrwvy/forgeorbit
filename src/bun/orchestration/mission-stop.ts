import { db, runs, tasks, taskQualityReviews } from "../db.ts";
import { runTerminations } from "../run-terminations.ts";
import { autonomyPolicyStore } from "../autonomy/policy-store.ts";
import type { MissionStore } from "./mission-store.ts";
import type { MissionRecord, MissionTaskPlan } from "../../shared/orchestration/types.ts";

export function missionRunStopped(runId: string): boolean {
  return !!db.query("SELECT 1 FROM autonomy_run_stops WHERE run_id = ?").get(runId);
}

function release(missionId: string, taskId: string) {
  db.run("DELETE FROM orchestration_reservations WHERE mission_id = ? AND task_id = ?", [missionId, taskId]);
  // Consumed launches still count towards the budget. Only an unused claim is refundable.
  db.run(`UPDATE autonomy_action_reservations
    SET status = CASE status WHEN 'reserved' THEN 'cancelled' ELSE 'released' END, updated_at = ?
    WHERE mission_id = ? AND task_id = ? AND action IN ('launch_task','run_qc')
      AND status IN ('reserved','consumed')`, [Date.now(), missionId, taskId]);
}

function finishTask(task: MissionTaskPlan, reason: string) {
  task.phase = "cancelled";
  task.phaseReason = reason;
  task.pendingLaunch = undefined;
  task.waitingOn = undefined;
}

function updateCounts(mission: MissionRecord) {
  const running = mission.plan.tasks.filter(task => task.phase === "running" || task.phase === "qc_running");
  mission.state.runningTasks = running.length;
  mission.state.activeSpecialists = [...new Set(running.map(task => task.phase === "qc_running" ? "reviewer" : task.specialistRole))];
  if (!running.length) mission.state.resourceUsage = {};
  mission.state.awaitingQcTasks = mission.plan.tasks.filter(task => task.phase === "awaiting_qc").length;
  mission.state.awaitingOwnerTasks = mission.plan.tasks.filter(task => task.phase === "awaiting_owner").length;
  mission.state.blockedTasks = mission.plan.tasks.filter(task => task.phase === "blocked").length;
}

/** Freeze stop intent before signalling anything. A task id alone is never evidence that we own its current run. */
export function requestMissionStop(store: MissionStore, missionId: string, reason: string, emergency: boolean): string[] {
  return db.transaction(() => {
    const mission = store.getMission(missionId);
    if (!mission) return [];
    const binding = autonomyPolicyStore.getBinding(missionId);
    const stopped = new Set(binding?.emergencyTaskIds);
    const live: string[] = [];
    for (const task of mission.plan.tasks) {
      if (task.phase === "completed") continue;
      const slot = store.getReservation(task.taskId);
      const own = slot?.missionId === missionId ? slot : null;
      if (emergency && !own && !["starting", "running", "awaiting_qc", "qc_running"].includes(task.phase)) continue;
      if (emergency) stopped.add(task.taskId);
      const reviewId = own?.qcReviewId ?? task.qcReviewId;
      const review = reviewId ? taskQualityReviews.get(reviewId) : null;
      const ids = new Set([own?.runId, task.runId, review?.reviewRunId]);
      let draining = !!db.query("SELECT 1 FROM autonomy_run_stops WHERE mission_id = ? AND task_id = ? AND settled_at IS NULL")
        .get(missionId, task.taskId);
      for (const id of ids) {
        if (!id) continue;
        const run = runs.get(id);
        if (!run || run.taskId !== task.taskId || (run.qcReviewId && run.qcReviewId !== reviewId)) continue;
        if (run.status !== "running" && !uncertain(id) && !(review?.reviewRunId === id && review.status === "running")) continue;
        db.run(`INSERT OR IGNORE INTO autonomy_run_stops(run_id, mission_id, task_id, requested_at)
          VALUES (?, ?, ?, ?)`, [id, missionId, task.taskId, Date.now()]);
        draining = true;
        live.push(id);
      }
      if (!draining) {
        release(missionId, task.taskId);
        finishTask(task, reason);
      } else task.phaseReason = reason;
    }
    if (binding) autonomyPolicyStore.upsertBinding({
      ...binding, outcome: emergency ? "paused" : "cancelled", emergencyTaskIds: [...stopped],
    });
    updateCounts(mission);
    store.saveMissionPlanState(mission.id, mission.plan, mission.state);
    return live;
  }).immediate();
}

function uncertain(id: string) {
  const outcome = runTerminations.get(id)?.outcome;
  return outcome === "unconfirmed" || outcome === "recovered-alive" || outcome === "recovered-unknown";
}

/** Restart can fall between the terminal run write and its asynchronous QC callback. */
export async function recoverStoppedReviews(): Promise<void> {
  const stops = db.query<{ run_id: string; task_id: string }, []>(
    "SELECT run_id, task_id FROM autonomy_run_stops WHERE settled_at IS NULL",
  ).all();
  if (!stops.length) return;
  const { settleQcReviewRun } = await import("../task-quality-control-settle.ts");
  for (const stop of stops) {
    const run = runs.get(stop.run_id);
    if (!run?.qcReviewId || run.taskId !== stop.task_id || run.status === "running" || uncertain(run.id)) continue;
    const review = taskQualityReviews.get(run.qcReviewId);
    if (review?.status !== "running" || review.reviewRunId !== run.id || review.taskId !== stop.task_id) continue;
    await settleQcReviewRun(run.id, "cancelled");
  }
}

/** A successful exit can precede the QC callback. Only the exact current mission
 * review may consume its persisted transcript, never a manual or replaced run. */
export async function recoverSuccessfulMissionReviews(store: MissionStore) {
  const slots = store.listActiveReservations().filter(slot => slot.status === "qc_running");
  if (!slots.length) return;
  const { settleQcReviewRun } = await import("../task-quality-control-settle.ts");
  const { isTaskRunLive } = await import("../orchestrator.ts");
  for (const { id, missionId, taskId, runId, qcReviewId } of slots) {
    if (!runId || !qcReviewId || runs.get(runId)?.status !== "succeeded") continue;
    await settleQcReviewRun(runId, "succeeded", reviewId => {
      if (reviewId !== qcReviewId) return false;
      const slot = store.getReservation(taskId);
      if (slot?.id !== id || slot.missionId !== missionId || slot.status !== "qc_running" ||
          slot.runId !== runId || slot.qcReviewId !== qcReviewId) return false;
      const mission = store.getMission(missionId);
      if (!mission || (mission.status !== "running" && mission.status !== "paused")) return false;
      const plan = mission.plan.tasks.find(row => row.taskId === taskId);
      if (!plan?.runId || plan.phase !== "qc_running" || plan.qcReviewId !== qcReviewId || plan.projectPath !== slot.projectPath) return false;
      const task = tasks.get(taskId);
      if (task?.runId !== runId || task.column !== "running" || task.archivedAt != null ||
          task.qcState?.activeReviewId !== qcReviewId || isTaskRunLive(taskId)) return false;
      const review = taskQualityReviews.getActive(taskId);
      const resource = plan.reviewerBinding ?? plan;
      if (review?.id !== qcReviewId || review.status !== "running" || review.reviewRunId !== runId ||
          review.implementationRunId !== plan.runId || review.projectPath !== plan.projectPath ||
          review.reviewerHarness !== resource.harnessId || review.reviewerModel !== resource.modelId ||
          review.reviewerEmployeeId !== (plan.objectiveTask?.reviewerId ?? null)) return false;
      const implementation = runs.get(plan.runId);
      const run = runs.get(runId);
      return implementation?.taskId === taskId && implementation.status === "succeeded" && !implementation.qcReviewId &&
        run?.taskId === taskId && run.qcReviewId === qcReviewId && run.agent === review.reviewerHarness &&
        run.status === "succeeded" && run.exitCode === 0 && run.endedAt != null && !uncertain(runId) && !missionRunStopped(runId);
    });
  }
}

/** Called on run settlement and after orphan recovery, even when normal scheduler ticks skip this mission. */
export function settleMissionStops(store: MissionStore, runId?: string) {
  const rows = db.query<{run_id: string; mission_id: string; task_id: string}, [string | null, string | null]>(
    "SELECT run_id, mission_id, task_id FROM autonomy_run_stops WHERE settled_at IS NULL AND (? IS NULL OR run_id = ?)",
  ).all(runId ?? null, runId ?? null);
  for (const row of rows) {
    const run = runs.get(row.run_id);
    if (!run || run.status === "running" || uncertain(run.id)) continue;
    if (run.qcReviewId && taskQualityReviews.get(run.qcReviewId)?.status === "running") continue;
    db.transaction(() => {
      if (!db.run("UPDATE autonomy_run_stops SET settled_at = ? WHERE run_id = ? AND settled_at IS NULL", [Date.now(), run.id]).changes) return;
      if (db.query("SELECT 1 FROM autonomy_run_stops WHERE mission_id = ? AND task_id = ? AND settled_at IS NULL")
        .get(row.mission_id, row.task_id)) return;
      release(row.mission_id, row.task_id);
      const mission = store.getMission(row.mission_id);
      const task = mission?.plan.tasks.find(item => item.taskId === row.task_id);
      if (!mission || !task) return;
      finishTask(task, task.phaseReason ?? "Stopped by Owner");
      updateCounts(mission);
      store.saveMissionPlanState(mission.id, mission.plan, mission.state);
    }).immediate();
  }
}

/** Ordinary pause lets work finish but must not occupy a worker until the next resume. */
export function settlePausedSlots(store: MissionStore, runId?: string) {
  for (const slot of store.listActiveReservations()) {
    if (runId && slot.runId !== runId) continue;
    const mission = store.getMission(slot.missionId);
    if (mission?.status !== "paused") continue;
    const task = mission.plan.tasks.find(row => row.taskId === slot.taskId);
    if (!task) continue;
    const reviewId = slot.qcReviewId ?? task.qcReviewId;
    const review = reviewId ? taskQualityReviews.get(reviewId) : null;
    const id = review?.reviewRunId ?? slot.runId;
    const run = id ? runs.get(id) : null;
    if (!run || run.taskId !== task.taskId || run.status === "running" || uncertain(run.id) || missionRunStopped(run.id)) continue;
    if (review && (review.status === "pending" || review.status === "running")) continue;
    if (review?.reviewRunId === run.id) {
      task.qcReviewId = review.id;
      task.runId = review.implementationRunId ?? task.runId;
      task.phase = "awaiting_qc";
    } else {
      task.runId = run.id;
      task.phase = run.status === "succeeded" ? "awaiting_qc" : run.status === "cancelled" ? "cancelled" : "failed";
      if (task.phase === "awaiting_qc") task.blockedStage = "reviewer";
    }
    db.transaction(() => {
      release(mission.id, task.taskId);
      updateCounts(mission);
      store.saveMissionPlanState(mission.id, mission.plan, mission.state);
    }).immediate();
  }
}
