/**
 * Shared setup for fixtures that need an ordinary task to be executable.
 *
 * The product's admission contract is deliberate: a Backlog task is a draft,
 * it becomes executable only after the project manager admits it to the
 * project inbox and the owner moves it to Ready (`columnExecutionBlocked`).
 * Legacy suites used to create a Backlog task and call `startTask` directly,
 * which is exactly what the product now refuses.
 *
 * This helper walks the REAL path (`admitTaskToInbox` → `Ready`) instead of
 * writing a column directly, so a fixture can never claim a task is admitted
 * when the production checks would disagree. It stays test-only and lives
 * under `test-support/` so no runtime bundle imports it.
 *
 * Every import is dynamic: a test file sets `AGETOR_DATA_DIR` at module top
 * level, before its first `await import("./db.ts")`. A static import here
 * would pull `db.ts` in before that assignment and bind the wrong database.
 */

/** Move one disposable fixture task through Backlog → inbox → Ready. */
export async function admitFixtureTaskToReady(taskId: string, projectPath: string): Promise<void> {
  await admitFixtureTasksToReady(projectPath, [taskId]);
}

/**
 * Move disposable fixture tasks through Backlog → inbox → Ready.
 * Tasks already in Ready (created with `column: "ready"`, which is a valid
 * starting column) are left alone. A task that is neither Backlog nor Ready
 * is refused loudly so a fixture can't silently skip the contract.
 */
export async function admitFixtureTasksToReady(projectPath: string, taskIds: readonly string[]): Promise<void> {
  const { tasks } = await import("../db.ts");
  const { admitTaskToInbox } = await import("../pm-intake.ts");
  for (const taskId of taskIds) {
    const task = tasks.get(taskId);
    if (!task) throw new Error(`fixture task ${taskId} is missing`);
    if (task.column === "ready") continue;
    if (task.column === "backlog") {
      const admitted = admitTaskToInbox(taskId, projectPath);
      if (!admitted.ok) throw new Error(`fixture admission failed for ${taskId}: ${admitted.error}`);
    } else if (task.column !== "inbox") {
      throw new Error(`fixture task ${taskId} is in "${task.column}", not an intake column`);
    }
    tasks.update(taskId, { column: "ready" });
  }
}
