/** Child of handsoff-lifecycle.suite.ts. Leave the durable record exactly where a process loss would. */
import path from "node:path";

const [, , taskId, phase] = process.argv;
const home = process.env.HOME;
if (!taskId || !phase || !home || !path.basename(home).startsWith("fo-handsoff-")
    || process.env.FORGEORBIT_DATA_DIR !== path.join(home, "data")
    || process.env.AGETOR_DATA_DIR !== process.env.FORGEORBIT_DATA_DIR
    || process.env.AGETOR_CODEX_DRIVER !== "fake" || process.env.AGETOR_CLAUDE_DRIVER !== "fake") {
  throw new Error("Requires the disposable hands-off lifecycle fixture.");
}

const store = await import("../db.ts");
await import("../orchestrator.ts");
const { initEmployeeExecutionTracking } = await import("../employee-run.ts");
const driver = await import("./driver.ts");
const { handsoffStore } = await import("./store.ts");
const { __testing } = await import("../task-workspace.ts");

if (store.dataDir !== process.env.FORGEORBIT_DATA_DIR || !store.tasks.get(taskId)?.workdir.startsWith(home + path.sep)) {
  throw new Error("Unexpected fixture profile or project.");
}
initEmployeeExecutionTracking();
driver.initHandsoff();

const append = handsoffStore.appendEvent.bind(handsoffStore);
handsoffStore.appendEvent = (run, kind, ...rest) => {
  append(run, kind, ...rest);
  if (run.taskId !== taskId) return;
  if (phase === "during-done" && kind === "done") process.exit(90);
  if (phase === "after-apply" && kind === "applied") process.exit(87);
  if (kind === "needs-owner" || kind === "done" || kind === "failed" || kind === "cancelled") {
    if (phase !== "recover") {
      console.error("Task settled before interruption", kind, handsoffStore.getRun(run.id)?.blocker);
      process.exit(88);
    }
    queueMicrotask(() => process.exit(0));
  }
};

if (phase === "recover") {
  const run = handsoffStore.latestRunForTask(taskId)!;
  driver.recoverHandsoff();
  if (run.status !== "active") {
    // A restart and duplicate callbacks after settlement must leave the durable result alone.
    await Promise.all([driver.wake(run.id), driver.wake(run.id)]);
    process.exit(0);
  }
} else if (phase === "before-write" || phase === "after-apply" || phase === "during-done") {
  if (phase === "before-write") __testing.beforePublishWrite = () => process.exit(86);
  driver.submitTask(taskId);
} else {
  throw new Error("Unknown interruption point.");
}

// Keep the event loop alive through unref'ed driver timers. Only recorded events signal success.
setTimeout(() => {
  const run = handsoffStore.latestRunForTask(taskId);
  console.error("No lifecycle checkpoint", run?.status, run?.stage, run?.blocker);
  process.exit(89);
}, 30_000);
