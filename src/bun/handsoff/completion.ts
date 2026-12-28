import { effectiveHandsoffPolicy, type HandsoffPolicy } from "../../shared/handsoff.ts";
import { autonomyPolicyStore } from "../autonomy/policy-store.ts";
import { db, taskQualityReviews, tasks } from "../db.ts";
import { checkProjectLaunchAdmission } from "../project-lifecycle.ts";
import { ownerProjectOf } from "../project-ownership.ts";
import { getRequest, isWorkspaceDevelopmentEnabled, matchesHandsoffTest } from "../project-permissions.ts";
import { getTaskWorkspace, publicationAlignmentForRun } from "../task-workspace.ts";
import { stagingFingerprint } from "./evidence.ts";
import { handsoffStore } from "./store.ts";

export interface CompletionCandidate {
  taskId: string;
  projectPath: string;
  reviewId: string | null;
  requestId: string | null;
  policy: HandsoffPolicy;
  canComplete: (action: "test" | "apply" | "done") => boolean;
}

export const testRequired = "A passing offline test for this review is required. Check the project's test permissions and enable offline testing before trying again.";
export const partialPublication = "Changes were partially applied. Open the task and check the recorded file results before continuing.";

/** Synchronous, including the final policy and disk reads. Never authorize from a UI summary or a prior round. */
export function completionBlock(candidate: CompletionCandidate, action: "test" | "apply" | "done"): string | null {
  const { taskId, projectPath, reviewId } = candidate;
  const task = tasks.get(taskId);
  const policy = effectiveHandsoffPolicy(candidate.policy, handsoffStore.getPolicy(projectPath)?.policy ?? null);
  if (!policy.enabled || autonomyPolicyStore.readEmergency().active
      || !task || task.archivedAt != null || task.column !== "review" || task.qcState?.latestVerdict !== "PASS"
      || ownerProjectOf(task.workdir, { fresh: true }) !== projectPath || !isWorkspaceDevelopmentEnabled(projectPath)
      || !checkProjectLaunchAdmission(projectPath).allowed) return "This work is no longer authorized for automatic completion.";
  if (action === "apply" && !policy.autoApply) return "Applying the result is left to you by this project's policy.";
  if (action === "done" && !policy.autoDone) return "Accepting the result is left to you by this project's policy.";
  const review = taskQualityReviews.listForTask(taskId).at(-1);
  const ws = getTaskWorkspace(taskId);
  if (!review || review.id !== reviewId || review.projectPath !== projectPath || review.status !== "complete" || review.verdict !== "PASS"
      || !ws || ws.projectPath !== projectPath || !ws.developerRunId || review.implementationRunId !== ws.developerRunId
      || !ws.scanComplete || ws.violation || ws.interruption) return "An independent passing review of this working copy is required.";
  const receipt = db.query<{ staged_fingerprint: string | null; staged_test_request_id: string | null }, [string]>(
    "SELECT staged_fingerprint, staged_test_request_id FROM task_quality_reviews WHERE id = ?",
  ).get(review.id);
  if (!receipt?.staged_fingerprint || receipt.staged_fingerprint !== stagingFingerprint(taskId)) {
    return "The working copy cannot be matched to the review. Request a new review of the current files.";
  }
  const unauthorized = "This work is no longer authorized for automatic completion.";
  if (action === "test") return !policy.runOfflineTests ? testRequired : candidate.canComplete(action) ? null : unauthorized;
  const id = candidate.requestId ?? receipt.staged_test_request_id;
  if (policy.requireTest || id) {
    const test = id && getRequest(id);
    if (!test || test.taskId !== taskId || test.projectPath !== projectPath || test.cwd !== ws.stagingPath
        || test.sourceFingerprint !== receipt.staged_fingerprint || test.isolation !== "macos-offline-seatbelt"
        || test.status !== "completed" || test.exitCode !== 0 || test.startedAt == null || test.finishedAt == null
        || test.finishedAt < test.startedAt || !matchesHandsoffTest(test)) return testRequired;
    if (id !== receipt.staged_test_request_id) {
      db.run("UPDATE task_quality_reviews SET staged_test_request_id = ? WHERE id = ?", [test.id, review.id]);
    }
  }
  if (action === "done" && (ws.status === "published" || ws.changes.some(c => c.scope === "output" && c.kind !== "unchanged"))) {
    const blocker = publicationAlignmentForRun(ws.developerRunId).blocker;
    if (blocker) return blocker;
  }
  return candidate.canComplete(action) ? null : unauthorized;
}
