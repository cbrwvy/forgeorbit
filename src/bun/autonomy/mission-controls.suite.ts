import { afterEach, expect, test } from "bun:test";
import { formatQcVerdictBlock } from "../../shared/task-quality-control.ts";
import { writeCodexProfileFixture, writeSyntheticCodexProfile } from "../../../e2e/codex-profile-fixture.ts";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = realpathSync(mkdtempSync(join(tmpdir(), "mission-controls-")));
const home = join(root, "home");
const data = join(root, "data");
mkdirSync(home, { mode: 0o700 });
Object.assign(process.env, {
  HOME: home, AGETOR_DATA_DIR: data, FORGEORBIT_DATA_DIR: data,
  AGETOR_USAGE_OFFLINE: "1", AGETOR_DISABLE_UPDATES: "1", AGETOR_TMUX_BIN: "/bin/echo",
  AGETOR_CODEX_DRIVER: "fake", AGETOR_CLAUDE_DRIVER: "fake",
  AGETOR_CODEX_BIN: writeCodexProfileFixture(root, process.execPath), AGETOR_CLAUDE_BIN: "/bin/echo",
  AGETOR_FAKE_QC_VERDICT: "PASS", AGETOR_FAKE_CLAUDE_RESOLVE_DELAY_MS: "50",
  FORGEORBIT_EMBEDDING_MODEL_ROOT: join(root, "no-model"),
});
for (const provider of ["GEMINI", "FX", "CURSOR", "ANTIGRAVITY"]) {
  process.env["AGETOR_" + provider + "_BIN"] = join(root, "absent");
}
const { db, tasks, harnesses, projects, runs, taskQualityReviews } = await import("../db.ts");
const { ClaudeProfiles, __setClaudeAuthProbeForTest } = await import("../claude-profiles.ts");
const { noteAuthenticationCheck } = await import("../multiaccount/registry.ts");
const { missionStore } = await import("../orchestration/mission-store.ts");
const { missionScheduler: scheduler } = await import("../orchestration/mission-scheduler.ts");
const { autonomyPolicyStore: store } = await import("./policy-store.ts");
const engine = await import("./policy-engine.ts");
const coordinator = await import("./coordinator.ts");
const orchestrator = await import("../orchestrator.ts");
(await import("../employee-run.ts")).initEmployeeExecutionTracking();
const directory = join(home, "synthetic");
mkdirSync(directory, { mode: 0o700 });
__setClaudeAuthProbeForTest(async (dir) => ({ loggedIn: dir === directory, configDirectory: dir }));
const account = new ClaudeProfiles().register({ directory, homeAccessAccepted: true, displayName: "Synthetic" });
noteAuthenticationCheck(db, account.accountId, "authenticated", Date.now());
harnesses.setEnabled(account.harnessId, true);
harnesses.setEnabled("claude-code", true);
harnesses.setEnabled("codex", true);
harnesses.setEnabled("cursor", false);

function project() {
  const dir = mkdtempSync(join(root, "project-"));
  projects.upsert(dir, "Fixture");
  return dir;
}

function activate(dirs: string[], maxLaunches = 12) {
  const policy = engine.createAutonomyPolicy({
    mode: "full-autonomy", scopeKind: dirs.length === 1 ? "project" : "workspace",
    scopeRef: dirs.length === 1 ? dirs[0] : "workspace", projects: dirs,
    specialistRoles: ["developer", "reviewer", "head"], providers: ["claude-code"],
    models: ["haiku-4.5", "sonnet-5"], accounts: [account.accountId],
    maxConcurrentWorkers: 1, maxLaunches, maxDurationMs: 3600000, maxReworkAttempts: 1,
    permittedActions: ["create_task", "assign_specialist", "plan_task", "launch_task", "run_qc", "request_rework",
      "select_model", "complete_task", "update_mission_status", "coordinate_projects"],
    qc: { required: true, requireIndependentReviewer: true }, completion: { autoComplete: true, conditions: ["qc_pass"] },
    expiresAt: Date.now() + 3600000,
  });
  return { policy, grant: engine.activateAutonomyPolicy(policy.id) };
}
type Grant = ReturnType<typeof activate>;
async function prepare({ policy }: Grant, projectPath: string, dependent = false) {
  const proposals = [{ title: "One", projectPath }, ...(dependent
    ? [{ title: "Two", projectPath, dependsOnTitles: [{ title: "One" }] }] : [])];
  const { mission } = await coordinator.prepareAutonomousMission({ policyId: policy.id, title: "Test", goal: "Test", proposals });
  return { id: mission.id, task: mission.plan.tasks[0]!.taskId, next: mission.plan.tasks[1]?.taskId };
}
async function until(observed: () => boolean) {
  const deadline = Date.now() + 12000;
  while (!observed()) {
    if (Date.now() > deadline) throw new Error("Mission did not reach the expected persisted state.");
    await Bun.sleep(20);
  }
}
async function client() {
  const ready = crypto.randomUUID();
  const child = Bun.spawn([process.execPath, "--no-env-file", join(import.meta.dir, "mission-controls-client.fixture.ts"), root, ready],
    { env: process.env, stdin: "pipe", stdout: "pipe", stderr: "pipe", timeout: 20000 });
  await until(() => existsSync(join(root, ready)) || child.exitCode != null);
  return async (request: unknown) => {
    if (child.exitCode == null) {
      child.stdin.write(JSON.stringify(request));
      child.stdin.end();
    }
    const [exit, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect(exit, err).toBe(0);
    return JSON.parse(out.trim().split("\n").at(-1)!);
  };
}

async function reopen() {
  const result = await (await client())({ reopen: true });
  expect(result.outstanding).toEqual([]);
}

const plan = (id: string) => missionStore.getMission(id)!.plan.tasks[0]!;
const held = "30000";
let interruptedReviewerMission: string | undefined;
afterEach(async () => {
  coordinator.resetAutonomyLoopForTest();
  // A failed restart assertion leaves no live process to drain this fixture's
  // slot. Use the existing stop path so the next mission can still dispatch.
  if (interruptedReviewerMission) {
    const id = interruptedReviewerMission;
    interruptedReviewerMission = undefined;
    if (plan(id).phase === "qc_running") {
      const { recoverStoppedReviews, settleMissionStops } = await import("../orchestration/mission-stop.ts");
      await scheduler.cancelMission(id);
      await recoverStoppedReviews();
      settleMissionStops(missionStore);
    }
  }
  for (const mission of missionStore.listMissions()) {
    if (mission.status === "running") await scheduler.pauseMission(mission.id);
  }
  for (const task of tasks.list()) {
    for (const run of runs.listForTask(task.id)) if (orchestrator.isRunLive(run.id)) await orchestrator.cancelRun(run.id);
  }
  if (store.readEmergency().active) coordinator.clearEmergencyStop();
  process.env.AGETOR_FAKE_CLAUDE_RESOLVE_DELAY_MS = "50";
  delete process.env.AGETOR_FAKE_QC_DELAY_MS;
  delete process.env.AGETOR_FAKE_CODEX_RESOLVE_DELAY_MS;
});
// The isolated runner may still have queued Done observers after the last assertion.
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

test("Emergency Stop targets the active Reviewer, leaves a manual run alone and never resumes on clear", async () => {
  process.env.AGETOR_FAKE_QC_DELAY_MS = held;
  process.env.AGETOR_FAKE_CODEX_RESOLVE_DELAY_MS = held;
  const dir = project();
  const { task, id, next } = await prepare(activate([dir]), dir, true);
  await until(() => plan(id).phase === "qc_running");
  const review = taskQualityReviews.get(plan(id).qcReviewId!)!;
  const devId = plan(id).runId!;
  expect(review.implementationRunId).toBe(devId);
  expect(orchestrator.isRunLive(review.reviewRunId!)).toBe(true);
  const manual = await orchestrator.createTask({
    workdir: project(), title: "Manual", prompt: "Manual", column: "ready", agent: "codex",
    model: "gpt-6.1-sol", mode: "auto", isolation: "none",
  });
  if ("error" in manual) throw new Error(manual.error);
  const manualRun = await orchestrator.startTask(manual.task.id);
  if ("error" in manualRun) throw new Error(manualRun.error);
  const result = await coordinator.emergencyStopAutonomy("during review");
  expect(result.outstanding).not.toContain(devId);
  if (orchestrator.isRunLive(review.reviewRunId!)) expect(result.outstanding).toContain(review.reviewRunId!);
  expect(coordinator.runningTasksNotStopped()).toBe(1);
  await until(() => taskQualityReviews.get(review.id)?.status === "complete");
  expect(taskQualityReviews.get(review.id)?.verdict).toBeNull();
  expect(runs.get(review.reviewRunId!)?.status).toBe("cancelled");
  expect(store.readEmergency().outstanding).toEqual([]);
  expect(orchestrator.isRunLive(manualRun.runId)).toBe(true);
  expect(missionStore.listActiveReservations(id)).toEqual([]);
  coordinator.clearEmergencyStop();
  await coordinator.recoverAutonomy();
  await scheduler.recoverOrchestrationMissions();
  await scheduler.tickMission(id);
  expect(missionStore.getMission(id)?.status).toBe("paused");
  await reopen();
  expect(runs.listForTask(task)).toHaveLength(2);
  expect(runs.listForTask(next!)).toEqual([]);
  expect(tasks.get(task)?.column).not.toBe("done");
}, 30000);

function launch(owner: Grant, projectPath: string, taskId: string, action: "launch_task" | "run_qc" = "launch_task") {
  return engine.authorizeAutonomyAction({
    requiredActivationId: owner.grant.id,
    targetKey: `${action}:${taskId}:0`,
    target: { action, projectPath, taskId, role: action === "run_qc" ? "reviewer" : "developer",
      provider: "claude-code", model: "haiku-4.5", accountId: account.accountId },
  });
}

function spend(owner: Grant, dir: string, taskId: string) {
  const result = launch(owner, dir, taskId);
  expect(result.launch).toBe(true);
  engine.consumeAutonomyReservation(result.reservationId!);
  engine.releaseAutonomyReservation(result.reservationId!);
}

test("draft leaves authority visible, activation retires v1 and revoking the policy closes all revisions", () => {
  const dir = project(), owner = activate([dir]);
  spend(owner, dir, "spent");
  expect(launch(owner, dir, "pending").launch).toBe(true);
  const { policy: draft } = engine.reviseAutonomyPolicy(owner.policy.id, { ...owner.policy.body, maxLaunches: 10 });
  expect(store.listPolicies().filter(p => p.id === owner.policy.id).map(p => p.status).sort()).toEqual(["active", "draft"]);
  const second = engine.activateAutonomyPolicy(draft.id, draft.revision);
  expect(store.getActivation(owner.grant.id)?.status).toBe("revoked");
  expect(store.reservationByKey(owner.grant.id, "launch_task:pending:0")?.status).toBe("cancelled");
  expect(store.reservationByKey(owner.grant.id, "launch_task:spent:0")?.status).toBe("released");
  expect(store.countLaunches(second.id)).toEqual({ used: 1, inFlight: 0 });
  expect(launch(owner, dir, "old-worker").launch).toBe(false);
  engine.revokeAutonomyPolicy(draft.id);
  // A legacy profile could retain an older open grant behind an already closed latest revision.
  store.setActivationStatus(owner.grant.id, "active");
  store.setPolicyStatus(owner.policy.id, 1, "active");
  engine.revokeAutonomyPolicy(draft.id);
  engine.revokeAutonomyPolicy(draft.id);
  expect(store.activeActivations().filter(a => a.policyId === draft.id)).toHaveLength(0);
  expect(launch(owner, dir, "late").launch).toBe(false);
  const revokes = db.query("SELECT target_id FROM activity_events WHERE event_type='autonomy.policy.revoked' AND json_extract(payload_json,'$.policyId')=?").all(draft.id);
  expect(revokes).toHaveLength(2);
});

test("a revoked revision cannot dispatch a waiting dependency after a restart", async () => {
  const dir = project(), owner = activate([dir]);
  process.env.AGETOR_FAKE_CLAUDE_RESOLVE_DELAY_MS = held;
  const { id, next } = await prepare(owner, dir, true);
  await until(() => plan(id).phase === "running");
  const revised = engine.reviseAutonomyPolicy(owner.policy.id, { ...owner.policy.body, maxLaunches: 9 });
  engine.activateAutonomyPolicy(owner.policy.id, revised.policy.revision);
  engine.revokeAutonomyPolicy(owner.policy.id);
  await coordinator.recoverAutonomy();
  await scheduler.recoverOrchestrationMissions();
  await scheduler.tickMission(id);
  await reopen();
  expect(missionStore.getMission(id)?.status).toBe("cancelled");
  expect(runs.listForTask(next!)).toHaveLength(0);
  expect(store.activeActivations().filter(a => a.policyId === owner.policy.id)).toHaveLength(0);
}, 30000);

for (const broadFirst of [true, false]) {
  test(`an overlapping project cap holds across grant switches, workspace first = ${broadFirst}`, () => {
    const dir = project(), other = project();
    const early = broadFirst ? activate([dir, other]) : null;
    const projectPolicy = activate([dir], 2);
    spend(projectPolicy, dir, "first");
    const workspace = early ?? activate([dir, other]);
    const winner = launch(workspace, dir, "second");
    expect(winner.launch).toBe(true);
    expect(launch(projectPolicy, dir, "third").launch).toBe(false);
    engine.consumeAutonomyReservation(winner.reservationId!);
    engine.releaseAutonomyReservation(winner.reservationId!);
    expect(store.countLaunches(projectPolicy.grant.id)).toEqual({ used: 2, inFlight: 0 });
    expect(launch(workspace, dir, "third").launch).toBe(false);
    expect(launch(workspace, dir, "second", "run_qc").launch).toBe(false);
    expect(launch(projectPolicy, dir, "second").launch).toBe(false);
    spend(workspace, other, "unrelated");
    expect(store.countLaunches(projectPolicy.grant.id).used).toBe(2);
    expect(store.countLaunches(workspace.grant.id).used).toBe(broadFirst ? 3 : 2);
  });
}

for (const role of ["developer", "reviewer"] as const) {
  test(`cancelling a mission drains the ${role} once and only refunds unclaimed work`, async () => {
    const dir = project(), owner = activate([dir]);
    process.env[role === "developer" ? "AGETOR_FAKE_CLAUDE_RESOLVE_DELAY_MS" : "AGETOR_FAKE_QC_DELAY_MS"] = held;
    const { task, id } = await prepare(owner, dir);
    await until(() => plan(id).phase === (role === "developer" ? "running" : "qc_running"));
    const live = runs.listForTask(task).find(run => run.status === "running")!;
    expect(live).toBeDefined();
    await scheduler.cancelMission(id);
    await scheduler.cancelMission(id);
    expect(phaseStillRunning()).toBe(false);
    function phaseStillRunning() {
      return orchestrator.isRunLive(live.id) && !missionStore.listActiveReservations(id).length;
    }
    await until(() => runs.get(live.id)?.status === "cancelled" && plan(id).phase === "cancelled");
    await scheduler.recoverOrchestrationMissions();
    await reopen();
    expect(plan(id).phase).toBe("cancelled");
    expect(missionStore.listActiveReservations(id)).toHaveLength(0);
    expect(store.countLaunches(owner.grant.id)).toEqual({ used: 1, inFlight: 0 });
    expect(tasks.get(task)?.qcState?.latestVerdict).toBeFalsy();
    process.env.AGETOR_FAKE_CLAUDE_RESOLVE_DELAY_MS = "30";
    process.env.AGETOR_FAKE_QC_DELAY_MS = "20";
    const second = await prepare(owner, dir);
    await until(() => missionStore.getMission(second.id)?.status === "completed");
    expect(runs.listForTask(second.task)).toHaveLength(2);
    expect(store.countLaunches(owner.grant.id)).toEqual({ used: 2, inFlight: 0 });
  }, 30000);
}

async function objective(deferred?: "supervised" | "policy") {
  const { EmployeeCore } = await import("../employee-core.ts");
  const { AccountCore } = await import("../account-core.ts");
  const { CodexProfiles } = await import("../codex-profiles.ts");
  const { routerV2Service } = await import("../router-v2/router-v2-service.ts");
  const { setProjectWorkspaceDevelopment } = await import("../project-permissions.ts");
  const { parseObjectiveRequest, saveObjectiveDraft, approveObjectiveMission } = await import("../orchestration/objective-mission.ts");
  const dirs = [project(), project()];
  for (const projectPath of dirs) {
    const git = (...args: string[]) => execFileSync("git", ["-C", projectPath, "-c", "commit.gpgSign=false",
      "-c", "core.hooksPath=/dev/null", "-c", "user.name=Fixture", "-c", "user.email=test@example.invalid", ...args]);
    git("init", "-q");
    writeFileSync(join(projectPath, "README.md"), "Untouched\n");
    git("add", "README.md");
    git("commit", "-qm", "Fixture");
    for (const role of ["Developer", "Reviewer"]) {
      new EmployeeCore(db).createWorker({ name: role, jobTitle: role, projectPath });
    }
    setProjectWorkspaceDevelopment(projectPath, true);
  }
  const dir = mkdtempSync(join(home, "objective-"));
  writeSyntheticCodexProfile(dir, "synthetic-objective");
  const profile = new CodexProfiles(new AccountCore(db)).register({ directory: dir, displayName: "Fixture " + dir.slice(-6) });
  const model = "gpt-6.1-sol";
  for (const scopeId of dirs) {
    const config = routerV2Service.getPolicy(scopeId);
    routerV2Service.savePolicy({ ...config, scopeId, constraints: { ...config.constraints,
      allowedHarnessIds: [profile.harnessId], allowedAccountIds: [profile.accountId], allowedModels: [model],
    } });
  }
  const policy = engine.createAutonomyPolicy({
    mode: "autonomous", scopeKind: "workspace", scopeRef: "workspace", projects: dirs,
    specialistRoles: ["developer", "reviewer"], providers: ["codex"], models: [model], accounts: [profile.accountId],
    maxConcurrentWorkers: 1, maxLaunches: 8, maxDurationMs: 300000, expiresAt: Date.now() + 300000,
    permittedActions: ["launch_task", "run_qc"], qc: { required: true }, completion: { autoComplete: false },
  });
  const grant = deferred === "supervised" ? undefined : engine.activateAutonomyPolicy(policy.id);
  const draft = saveObjectiveDraft(parseObjectiveRequest("Fixture", dirs), "<mission_plan>" + JSON.stringify({
    title: "Test", tasks: dirs.map((_, index) => ({ title: "Task " + index, project: "P" + (index + 1),
      ref: "T" + (index + 1), description: "Write note", deliverable: "Note", artifactPath: "note.md", dependsOn: index ? ["T1"] : [] })),
  }) + "</mission_plan>");
  const { mission } = await approveObjectiveMission(draft.id, draft.planDigest);
  if (!deferred) await scheduler.tickMission(mission.id);
  return { grant, mission, dirs };
}

test("objective Developer launch keeps its starting slot on competing ticks until restart", async () => {
  const { autonomyLaunchDecision } = await import("./gate.ts");
  const { mission, grant } = await objective("policy");
  const task = mission.plan.tasks[0]!;
  const { id } = mission;
  const { taskId } = task;
  const slot = missionStore.createReservation({
    missionId: id, taskId, projectPath: task.projectPath, employeeId: task.assignedEmployeeId!,
    harnessId: task.harnessId, accountId: task.accountId, modelId: task.modelId, status: "starting",
  });
  expect(autonomyLaunchDecision(mission, task).kind).toBe("allow");
  task.phase = "starting";
  missionStore.saveMissionPlanState(id, mission.plan, mission.state);
  db.run("UPDATE objective_mission_tasks SET operation_id = ? WHERE task_id = ?", [crypto.randomUUID(), taskId]);
  await scheduler.tickMission(id);
  expect(missionStore.getReservation(taskId)?.id).toBe(slot.id);
  expect(plan(id).phase).toBe("starting");
  expect(store.countLaunches(grant!.id).inFlight).toBe(1);
  await scheduler.recoverOrchestrationMissions();
  expect(plan(id)).toMatchObject({ phase: "awaiting_owner", recovery: "interrupted-launch" });
  expect(missionStore.getReservation(taskId)).toBeNull();
  expect(store.countLaunches(grant!.id)).toEqual({ used: 0, inFlight: 0 });
  expect(runs.listForTask(taskId)).toEqual([]);
}, 30000);

for (const conflict of ["an active operation", "a different mission"] as const) {
  test(`objective Developer launch cannot overwrite a claim belonging to ${conflict}`, async () => {
    const { mission: other } = await objective("supervised");
    await scheduler.pauseMission(other.id);
    const { mission } = await objective("supervised");
    const { id } = mission;
    await scheduler.tickMission(id);
    const { taskId, pendingLaunch } = plan(id);
    expect(pendingLaunch?.role).toBe("developer");
    const owner = conflict === "a different mission" ? other.id : id;
    const operation = conflict === "an active operation" ? crypto.randomUUID() : null;
    db.run("UPDATE objective_mission_tasks SET mission_id = ?, operation_id = ? WHERE task_id = ?", [owner, operation, taskId]);
    scheduler.confirmObjectiveLaunch(id, taskId, pendingLaunch!.operationId, "en");
    await scheduler.tickMission(id);
    expect(db.query("SELECT mission_id, operation_id FROM objective_mission_tasks WHERE task_id = ?").get(taskId))
      .toEqual({ mission_id: owner, operation_id: operation });
    expect(missionStore.getReservation(taskId)).toBeNull();
    expect(runs.listForTask(taskId)).toEqual([]);
  }, 30000);
}

test("objective Developer launch recovery never adopts another task's employee run", async () => {
  const { mission: draft } = await objective("supervised");
  await scheduler.tickMission(draft.id);
  const mission = missionStore.getMission(draft.id)!;
  const source = mission.plan.tasks[0]!;
  const target = mission.plan.tasks[1]!;
  const attempt = source.pendingLaunch!.operationId;
  const run = runs.insert({
    id: crypto.randomUUID(), taskId: source.taskId, agent: source.harnessId, status: "succeeded",
    startedAt: Date.now() - 1, endedAt: Date.now(), exitCode: 0, tmuxSession: null,
    claudeSessionId: null, codexSessionId: null, cursorSessionId: null, geminiSessionId: null, fxSessionId: null,
  });
  db.run("UPDATE employee_executions SET run_id = ? WHERE id = ?", [run.id, attempt]);
  missionStore.createReservation({
    missionId: mission.id, taskId: target.taskId, projectPath: target.projectPath, employeeId: target.assignedEmployeeId!,
    harnessId: target.harnessId, accountId: target.accountId, modelId: target.modelId, status: "starting",
  });
  target.phase = "starting";
  missionStore.saveMissionPlanState(mission.id, mission.plan, mission.state);
  db.run("UPDATE objective_mission_tasks SET operation_id = ? WHERE task_id = ?", [attempt, target.taskId]);
  await scheduler.recoverOrchestrationMissions();
  const recovered = missionStore.getMission(mission.id)!.plan.tasks[1]!;
  expect(recovered.runId).toBeUndefined();
  expect(recovered).toMatchObject({ phase: "awaiting_owner", recovery: "interrupted-launch" });
  expect(missionStore.getReservation(target.taskId)).toBeNull();
  expect(runs.listForTask(target.taskId)).toEqual([]);
}, 30000);

async function interruptedObjectiveReview(mode: "supervised" | "policy") {
  const { prepareQcReview } = await import("../task-quality-control.ts");
  const { autonomyReviewDecision } = await import("./gate.ts");
  const { mission, grant } = await objective(mode);
  const task = mission.plan.tasks[0]!;
  const { taskId, projectPath } = task;
  const resource = task.reviewerBinding!;
  const run = runs.insert({
    id: crypto.randomUUID(), taskId, agent: task.harnessId, status: "succeeded",
    startedAt: Date.now() - 1, endedAt: Date.now(), exitCode: 0, tmuxSession: null,
    claudeSessionId: null, codexSessionId: null, cursorSessionId: null, geminiSessionId: null, fxSessionId: null,
  });
  task.runId = run.id;
  tasks.update(taskId, { column: "review", runId: run.id });
  missionStore.createReservation({
    missionId: mission.id, taskId, projectPath, employeeId: task.objectiveTask!.reviewerId!,
    harnessId: resource.harnessId, accountId: resource.accountId, modelId: resource.modelId, status: "qc_running",
  });
  expect(autonomyReviewDecision(mission, task).kind).toBe(mode === "policy" ? "allow" : "legacy");
  const { review } = prepareQcReview({
    taskId, reviewerHarness: resource.harnessId, reviewerModel: resource.modelId,
    reviewerEmployeeId: task.objectiveTask!.reviewerId,
  }, { implementationRunId: run.id, objectiveMission: true });
  // Crash after persisting the preview and slot, before the Reviewer starts.
  task.phase = "qc_running";
  task.qcReviewId = review.id;
  missionStore.updateReservationStatus(taskId, "qc_running", { qcReviewId: review.id });
  db.run("UPDATE objective_mission_tasks SET operation_id = ? WHERE task_id = ?", [review.id, taskId]);
  missionStore.saveMissionPlanState(mission.id, mission.plan, mission.state);
  return { id: mission.id, taskId, review, grant };
}

// Preserve the exact crash boundary between the terminal run write and the QC callback.
async function terminalObjectiveReview(withVerdict = true) {
  const fixture = await interruptedObjectiveReview("policy");
  interruptedReviewerMission = fixture.id;
  const { taskId, review } = fixture;
  const reviewer = runs.insert({
    id: crypto.randomUUID(), taskId, agent: review.reviewerHarness, qcReviewId: review.id, status: "succeeded",
    startedAt: Date.now() - 1, endedAt: Date.now(), exitCode: 0, tmuxSession: null,
    claudeSessionId: null, codexSessionId: null, cursorSessionId: null, geminiSessionId: null, fxSessionId: null,
  });
  taskQualityReviews.markRunning(review.id, reviewer.startedAt);
  taskQualityReviews.linkReviewRun(review.id, reviewer.id);
  tasks.update(taskId, { column: "running", runId: reviewer.id, agent: review.reviewerHarness, model: review.reviewerModel });
  missionStore.updateReservationStatus(taskId, "qc_running", { runId: reviewer.id });
  if (withVerdict) runs.appendEvent(reviewer.id, "assistant", formatQcVerdictBlock({ verdict: "PASS", summary: "Verified result" }));
  return { ...fixture, reviewer };
}

for (const paused of [false, true]) {
  test(`restart recovers the recorded Reviewer verdict exactly once, paused = ${paused}`, async () => {
    const { id, taskId, grant, review, reviewer } = await terminalObjectiveReview();
    if (paused) await scheduler.pauseMission(id);
    expect(store.countLaunches(grant!.id).inFlight).toBe(1);
    await reopen();
    const settled = taskQualityReviews.get(review.id)!;
    expect(settled).toMatchObject({ status: "complete", verdict: "PASS", summary: "Verified result" });
    expect(tasks.get(taskId)).toMatchObject({
      column: "review", qcState: { activeReviewId: null, awaitingOwnerApproval: true, latestVerdict: "PASS", roundCount: 1 },
    });
    expect(missionStore.getMission(id)?.status).toBe(paused ? "paused" : "running");
    expect(plan(id).phase).toBe(paused ? "awaiting_qc" : "awaiting_owner");
    expect(missionStore.listActiveReservations(id)).toHaveLength(0);
    expect(store.countLaunches(grant!.id).inFlight).toBe(0);
    await (await import("../task-quality-control-settle.ts")).settleQcReviewRun(reviewer.id, "failed");
    await reopen();
    expect(taskQualityReviews.get(review.id)).toEqual(settled);
    expect(runs.listForTask(taskId)).toHaveLength(2);
    expect(runs.listForTask(missionStore.getMission(id)!.plan.tasks[1]!.taskId)).toHaveLength(0);
  }, 30000);
}

test("restart never infers a Reviewer PASS from a successful exit", async () => {
  const { id, taskId, review, reviewer } = await terminalObjectiveReview(false);
  runs.appendEvent(review.implementationRunId!, "assistant", formatQcVerdictBlock({ verdict: "PASS", summary: "Wrong run" }));
  runs.appendEvent(reviewer.id, "assistant", "Review interrupted without a verdict");
  await reopen();
  expect(taskQualityReviews.get(review.id)).toMatchObject({ status: "complete", verdict: "BLOCKED" });
  expect(tasks.get(taskId)?.qcState?.activeReviewId).toBeNull();
  expect(tasks.get(taskId)?.column).not.toBe("done");
  expect(plan(id).phase).toBe("failed");
  expect(missionStore.listActiveReservations(id)).toHaveLength(0);
  expect(runs.listForTask(taskId)).toHaveLength(2);
}, 30000);

test("restart leaves a mismatched Reviewer reservation and a superseded task untouched", async () => {
  const { id, taskId, review, reviewer } = await terminalObjectiveReview();
  missionStore.updateReservationStatus(taskId, "qc_running", { runId: review.implementationRunId });
  await reopen();
  expect(taskQualityReviews.get(review.id)?.status).toBe("running");
  expect(missionStore.getReservation(taskId)?.runId).toBe(review.implementationRunId);
  missionStore.updateReservationStatus(taskId, "qc_running", { runId: reviewer.id });
  tasks.update(taskId, { runId: review.implementationRunId });
  await reopen();
  expect(taskQualityReviews.get(review.id)?.status).toBe("running");
  expect(tasks.get(taskId)?.qcState?.latestVerdict).toBeFalsy();
  expect(tasks.get(taskId)?.runId).toBe(review.implementationRunId);
  expect(plan(id).phase).toBe("qc_running");
  expect(runs.listForTask(taskId)).toHaveLength(2);
  tasks.update(taskId, { runId: reviewer.id });
  await scheduler.recoverOrchestrationMissions();
  expect(taskQualityReviews.get(review.id)?.status).toBe("complete");
}, 30000);

test("interrupted objective QC starts the exact supervised preview once after fresh confirmation", async () => {
  const { id, taskId, review } = await interruptedObjectiveReview("supervised");
  await scheduler.recoverOrchestrationMissions();
  await scheduler.tickMission(id);
  expect(plan(id).pendingLaunch).toEqual({ role: "reviewer", operationId: review.id });
  expect(plan(id).recovery).toBeUndefined();
  expect(missionStore.listActiveReservations(id)).toEqual([]);
  expect(runs.listForTask(taskId)).toHaveLength(1);
  expect(() => scheduler.confirmObjectiveLaunch(id, taskId, "stale", "en")).toThrow();
  scheduler.confirmObjectiveLaunch(id, taskId, review.id, "en");
  await scheduler.tickMission(id);
  expect(plan(id).pendingLaunch).toBeUndefined();
  await until(() => taskQualityReviews.get(review.id)?.status === "complete");
  await scheduler.tickMission(id);
  expect(taskQualityReviews.listForTask(taskId)).toHaveLength(1);
  expect(taskQualityReviews.get(review.id)?.verdict).toBe("PASS");
  expect(runs.listForTask(taskId).filter(run => run.qcReviewId === review.id)).toHaveLength(1);
  expect(() => scheduler.confirmObjectiveLaunch(id, taskId, review.id, "en")).toThrow();
  expect(missionStore.listActiveReservations(id)).toEqual([]);
  expect(tasks.get(taskId)?.column).not.toBe("done");
}, 30000);

test("interrupted objective QC releases a consumed claim and holds without replay", async () => {
  const { id, taskId, grant, review } = await interruptedObjectiveReview("policy");
  expect(store.countLaunches(grant!.id).inFlight).toBe(1);
  await scheduler.recoverOrchestrationMissions();
  await scheduler.recoverOrchestrationMissions();
  await scheduler.tickMission(id);
  expect(store.countLaunches(grant!.id).inFlight).toBe(0);
  expect(plan(id)).toMatchObject({ phase: "awaiting_owner", recovery: "interrupted-launch", waitingOn: "recovery" });
  expect(plan(id).pendingLaunch).toBeUndefined();
  expect(() => scheduler.confirmObjectiveLaunch(id, taskId, review.id, "en")).toThrow();
  expect(taskQualityReviews.get(review.id)?.status).toBe("cancelled");
  expect(tasks.get(taskId)?.qcState?.activeReviewId).toBeNull();
  expect(missionStore.listActiveReservations(id)).toEqual([]);
  expect(runs.listForTask(taskId)).toHaveLength(1);
}, 30000);

test("interrupted objective QC recovers the slot preview before its plan write", async () => {
  const { id, taskId, grant, review } = await interruptedObjectiveReview("policy");
  // The slot already names this review but dispatch has not saved the updated plan or operation marker.
  const mission = missionStore.getMission(id)!;
  const task = mission.plan.tasks[0]!;
  task.phase = "running";
  task.qcReviewId = undefined;
  missionStore.saveMissionPlanState(id, mission.plan, mission.state);
  db.run("UPDATE objective_mission_tasks SET operation_id = NULL WHERE task_id = ?", [taskId]);
  await scheduler.recoverOrchestrationMissions();
  expect(plan(id)).toMatchObject({ phase: "awaiting_owner", recovery: "interrupted-launch", qcReviewId: review.id });
  expect(plan(id).pendingLaunch).toBeUndefined();
  expect(store.countLaunches(grant!.id).inFlight).toBe(0);
  expect(missionStore.listActiveReservations(id)).toEqual([]);
  expect(taskQualityReviews.get(review.id)?.status).toBe("cancelled");
  expect(taskQualityReviews.listForTask(taskId)).toHaveLength(1);
  expect(runs.listForTask(taskId)).toHaveLength(1);
}, 30000);

test("interrupted objective QC recovery leaves an in-progress launch alone on ordinary ticks", async () => {
  const { id, taskId, grant, review } = await interruptedObjectiveReview("policy");
  await scheduler.tickMission(id);
  expect(plan(id).phase).toBe("qc_running");
  expect(plan(id).pendingLaunch).toBeUndefined();
  expect(missionStore.getReservation(taskId)?.qcReviewId).toBe(review.id);
  expect(store.countLaunches(grant!.id).inFlight).toBe(1);
  expect(taskQualityReviews.get(review.id)?.status).toBe("pending");
  await scheduler.cancelMission(id);
  expect(store.countLaunches(grant!.id).inFlight).toBe(0);
}, 30000);

test("interrupted objective QC confirmation cannot start or cancel a different preview", async () => {
  const { id, taskId, review } = await interruptedObjectiveReview("supervised");
  await scheduler.recoverOrchestrationMissions();
  const qc = await import("../task-quality-control.ts");
  scheduler.confirmObjectiveLaunch(id, taskId, review.id, "en");
  qc.cancelPendingQcReview(review.id);
  const replacement = qc.prepareQcReview({
    taskId, reviewerHarness: review.reviewerHarness, reviewerModel: review.reviewerModel,
    reviewerEmployeeId: review.reviewerEmployeeId,
  }, { implementationRunId: review.implementationRunId!, objectiveMission: true }).review;
  await scheduler.tickMission(id);
  expect(plan(id).pendingLaunch).toBeUndefined();
  expect(taskQualityReviews.getActive(taskId)?.id).toBe(replacement.id);
  expect(taskQualityReviews.get(replacement.id)?.status).toBe("pending");
  expect(runs.listForTask(taskId)).toHaveLength(1);
  expect(missionStore.listActiveReservations(id)).toEqual([]);
  qc.cancelPendingQcReview(replacement.id);
}, 30000);

for (const role of ["developer", "reviewer"] as const) {
  test(`paused objective cancellation waits for exact ${role} settlement`, async () => {
    process.env.AGETOR_FAKE_CODEX_RESOLVE_DELAY_MS = role === "developer" ? held : "40";
    process.env.AGETOR_FAKE_QC_DELAY_MS = held;
    const { grant, mission, dirs } = await objective();
    if (!grant) throw new Error("Expected an activated objective policy.");
    const id = mission.id;
    const taskId = plan(id).taskId;
    await until(() => runs.listForTask(taskId).some(run => orchestrator.isRunLive(run.id) && !!run.qcReviewId === (role === "reviewer")));
    const live = runs.listForTask(taskId).find(run => run.status === "running")!;
    expect(store.countLaunches(grant.id)).toEqual({ used: 1, inFlight: 1 });
    await scheduler.pauseMission(id);
    const cancelling = scheduler.cancelMission(id);
    if (runs.get(live.id)?.status === "running") {
      expect(missionStore.listActiveReservations(id)).toHaveLength(1);
      expect(store.countLaunches(grant.id).inFlight).toBe(1);
    }
    await cancelling;
    await until(() => runs.get(live.id)?.status === "cancelled" && plan(id).phase === "cancelled");
    await scheduler.cancelMission(id);
    await scheduler.recoverOrchestrationMissions();
    await reopen();
    expect(plan(id).phase).toBe("cancelled");
    expect(missionStore.listActiveReservations(id)).toHaveLength(0);
    expect(store.countLaunches(grant.id)).toEqual({ used: 1, inFlight: 0 });
    expect(runs.listForTask(taskId)).toHaveLength(role === "developer" ? 1 : 2);
    expect(runs.listForTask(mission.plan.tasks[1]!.taskId)).toHaveLength(0);
    expect(tasks.get(taskId)?.qcState?.latestVerdict).toBeFalsy();
    for (const dir of dirs) expect(readFileSync(join(dir, "README.md"), "utf8")).toBe("Untouched\n");
  }, 30000);
}


for (const at of ["developer", "handoff", "reviewer"] as const) {
  test(`Emergency Stop at the exact ${at} boundary denies late success even across policy revocation`, async () => {
    const dir = project(), owner = activate([dir]);
    let stop: Promise<{ outstanding: string[] }> | undefined;
    let stoppedId: string | null = null;
    const unsubscribe = orchestrator.subscribeGlobal(event => {
      if (stop || event.kind !== "column" || tasks.get(event.taskId)?.workdir !== dir || !event.runId) return;
      const handoff = at === "handoff";
      if (handoff ? event.column !== "review"
        : event.column !== "running" || !!runs.get(event.runId)?.qcReviewId !== (at === "reviewer")) return;
      stoppedId = event.runId;
      // This synchronous notification precedes agent registration or the next stage's admission.
      stop = coordinator.emergencyStopAutonomy("exact boundary");
    });
    try {
      const { id, task, next } = await prepare(owner, dir, true);
      await until(() => !!stop);
      engine.revokeAutonomyPolicy(owner.policy.id);
      await stop;
      const runId = stoppedId!;
      await until(() => runs.get(runId)?.status !== "running");
      expect(runs.get(runId)?.status).toBe(at === "handoff" ? "succeeded" : "cancelled");
      if (at === "reviewer") {
        const reviewId = runs.get(runId)!.qcReviewId!;
        await (await import("../task-quality-control-settle.ts")).settleQcReviewRun(runId, "succeeded");
        expect(taskQualityReviews.get(reviewId)?.status).toBe("complete");
        expect(taskQualityReviews.get(reviewId)?.verdict).toBeNull();
      }
      await until(() => !store.readEmergency().outstanding.length);
      coordinator.clearEmergencyStop();
      await coordinator.recoverAutonomy();
      await scheduler.recoverOrchestrationMissions();
      expect(missionStore.getMission(id)?.status).toBe("cancelled");
      expect(plan(id).phase).toBe("cancelled");
      expect(runs.listForTask(task)).toHaveLength(at === "reviewer" ? 2 : 1);
      expect(runs.listForTask(next!)).toHaveLength(0);
      expect(tasks.get(task)?.column).not.toBe("done");
      expect(missionStore.listActiveReservations(id)).toHaveLength(0);
      expect(store.countLaunches(owner.grant.id)).toEqual({ used: 1, inFlight: 0 });
    } finally {
      unsubscribe();
    }
  }, 30000);
}

test("two missions on independent clients contend for the last developer debit under different grants", async () => {
  const dir = project(), other = project();
  const narrow = activate([dir], 2);
  const broad = activate([dir, other]);
  spend(broad, other, "unrelated-a");
  spend(broad, other, "unrelated-b");
  spend(narrow, dir, "before");
  const first = await client(), second = await client();
  const request = (grant: Grant, taskId: string) => ({ action: {
    missionId: "mission-" + taskId, requiredActivationId: grant.grant.id,
    targetKey: "launch_task:" + taskId + ":0",
    target: { projectPath: dir, taskId, action: "launch_task", role: "developer",
      provider: "claude-code", model: "haiku-4.5", accountId: account.accountId },
  } });
  const outcomes = await Promise.all([first(request(broad, "left")), second(request(narrow, "right"))]);
  expect(outcomes.filter(x => x.launch)).toHaveLength(1);
  const winner = outcomes[0].launch ? "left" : "right";
  expect(store.countLaunches(narrow.grant.id)).toEqual({ used: 2, inFlight: 1 });
  engine.releaseAutonomyReservation(outcomes.find(x => x.launch).id);
  await reopen();
  expect(launch(broad, dir, winner)).toMatchObject({ replayed: true, launch: false });
  expect(launch(narrow, dir, winner)).toMatchObject({ replayed: true, launch: false });
  expect(launch(broad, dir, "after").launch).toBe(false);
  expect(store.countLaunches(narrow.grant.id)).toEqual({ used: 2, inFlight: 0 });
  spend(broad, other, "unrelated-c");
  expect(store.countLaunches(broad.grant.id).used).toBe(5);
}, 30000);

test("legacy overlapping revisions are reconciled idempotently without losing narrower debits", async () => {
  const dir = project(), narrow = activate([dir], 2), broad = activate([dir, project()]);
  spend(broad, dir, "prior");
  const draft = engine.reviseAutonomyPolicy(narrow.policy.id, narrow.policy.body).policy;
  const latest = engine.activateAutonomyPolicy(draft.id);
  engine.revokeAutonomyPolicy(draft.id);
  // Seed the pre-migration combination of a hidden live revision, a closed successor
  // and a launch recorded only against the workspace's activation.
  store.setPolicyStatus(narrow.policy.id, 1, "active");
  store.setActivationStatus(narrow.grant.id, "active");
  db.run("DELETE FROM autonomy_action_coverage WHERE activation_id IN (?, ?)", [narrow.grant.id, latest.id]);
  const unused = store.insertReservation({ action: "launch_task", activationId: narrow.grant.id,
    policyId: narrow.policy.id, revision: 1, targetKey: "legacy", missionId: null, taskId: "unused",
    projectPath: dir, status: "reserved" });
  const sql = readFileSync(join(import.meta.dir, "../migrations/156_autonomy_controls.sql"), "utf8");
  db.transaction(() => db.exec(sql)).immediate();
  db.transaction(() => db.exec(sql)).immediate();
  await reopen();
  expect(store.openForPolicy(draft.id)).toHaveLength(0);
  expect(store.reservationByKey(narrow.grant.id, "legacy")).toMatchObject({ id: unused.id, status: "cancelled" });
  expect(store.getActivation(narrow.grant.id)?.status).toBe("revoked");
  expect(store.countLaunches(latest.id).used).toBe(1);
  expect(store.countLaunches(narrow.grant.id).used).toBe(1);
  expect(store.listJournal(100).filter(row => row.kind === "policy_superseded" && row.payload.activationId === narrow.grant.id)).toHaveLength(1);
}, 30000);

test("ordinary paused missions release settled capacity and continue from the same epoch only on resume", async () => {
  const dir = project(), owner = activate([dir]);
  let paused: Promise<unknown> | null = null;
  const unsubscribe = orchestrator.subscribeGlobal(event => {
    if (event.kind !== "column" || event.column !== "review" || tasks.get(event.taskId)?.workdir !== dir || paused) return;
    const slot = missionStore.getReservation(event.taskId)!;
    paused = scheduler.pauseMission(slot.missionId);
  });
  try {
    const { id, task } = await prepare(owner, dir);
    await until(() => !!paused && !missionStore.listActiveReservations(id).length);
    await reopen();
    expect(runs.listForTask(task)).toHaveLength(1);
    expect(store.countLaunches(owner.grant.id)).toEqual({ used: 1, inFlight: 0 });
    await scheduler.resumeMission(id);
    await until(() => missionStore.getMission(id)?.status === "completed");
    expect(runs.listForTask(task)).toHaveLength(2);
    expect(tasks.get(task)?.column).toBe("done");
  } finally {
    unsubscribe();
  }
}, 30000);

function admissionState() {
  return Object.fromEntries(["tasks", "employee_task_assignments", "ai_employees", "orchestration_missions",
    "orchestration_task_dependencies", "orchestration_reservations", "autonomy_activations", "autonomy_mission_bindings",
    "autonomy_action_reservations", "runs"].map(table => [table, db.query(`SELECT * FROM ${table} ORDER BY rowid`).all()]));
}

test("rejected preparations are atomic across bad graph references, names, roles, scope and a late binding rejection", async () => {
  const dir = project(), other = project(), owner = activate([dir]);
  const existing = await orchestrator.createTask({ workdir: dir, title: "Existing", prompt: "Existing",
    agent: account.harnessId, model: "haiku-4.5", mode: "auto", isolation: "none", column: "backlog" });
  if ("error" in existing) throw new Error(existing.error);
  const one = { title: "One", projectPath: dir };
  const two = { title: "Two", projectPath: dir, dependsOnTitles: [{ title: one.title }] };
  const submit = (proposals: Array<import("./coordinator.ts").MissionProposal>) =>
    coordinator.prepareAutonomousMission({ title: "Batch", goal: "Goal", policyId: owner.policy.id, proposals });
  // Finish the preceding successful control before comparing the entire durable inventory.
  await coordinator.finalizeAutonomyTick();
  const before = admissionState();
  for (const graph of [
    [one, { ...two, dependsOnTitles: [{ title: "Missing" }] }],
    [{ ...one, dependsOnTitles: [{ title: two.title }] }, two],
    [one, { ...one, title: " One " }, two],
    [one, { ...two, specialistRole: "absent" }],
    [one, { ...two, projectPath: other }],
    [one, { ...two, title: "   " }],
    [{ ...one, taskId: existing.task.id }, { ...two, taskId: existing.task.id }],
  ]) {
    for (let i = 0; i < 2; i++) {
      await expect(submit(graph)).rejects.toThrow();
      expect(admissionState()).toEqual(before);
    }
  }
  db.exec(`CREATE TEMP TRIGGER deny_last_binding BEFORE INSERT ON autonomy_mission_bindings
    BEGIN SELECT RAISE(ABORT, 'late binding rejection'); END`);
  try {
    await expect(submit([{ ...one, taskId: existing.task.id }, two])).rejects.toThrow(/late binding rejection/);
    expect(admissionState()).toEqual(before);
  } finally {
    db.exec("DROP TRIGGER deny_last_binding");
  }
  await reopen();
  expect(admissionState()).toEqual(before);
  const { mission } = await submit([one, two]);
  await until(() => missionStore.getMission(mission.id)?.status === "completed");
  expect(mission.plan.tasks[1]?.dependencies[0]?.taskId).toBe(mission.plan.tasks[0]!.taskId);
  expect(tasks.get(existing.task.id)?.column).toBe("backlog");
  for (const item of mission.plan.tasks) {
    expect(runs.listForTask(item.taskId)).toHaveLength(2);
    expect(tasks.get(item.taskId)?.column).toBe("done");
  }
}, 30000);

test("policy transitions are append-only and delayed command retries add no events after reopen", async () => {
  const owner = activate([project()]);
  const { autonomyHttp } = await import("./http.ts");
  const issue = (action: "pause" | "resume", commandId: string) => autonomyHttp(new Request(
    "http://127.0.0.1/api/autonomy/policies/" + owner.policy.id + "/" + action,
    { method: "POST", body: JSON.stringify({ commandId }) },
  ), true);
  const pause = crypto.randomUUID(), resume = crypto.randomUUID();
  const transitions = () => db.query<{ event_type: string; idempotency_key: string }, [string]>(
    "SELECT event_type, idempotency_key FROM activity_events WHERE target_id = ? AND event_type IN ('autonomy.policy.paused','autonomy.policy.resumed') ORDER BY sequence_id",
  ).all(owner.grant.id);
  expect((await issue("pause", pause)).status).toBe(200);
  expect(store.getActivation(owner.grant.id)?.status).toBe("paused");
  expect((await issue("resume", resume)).status).toBe(200);
  await reopen();
  expect((await issue("pause", crypto.randomUUID())).status).toBe(200);
  expect((await issue("resume", crypto.randomUUID())).status).toBe(200);
  expect(transitions().map(row => row.event_type)).toEqual(["autonomy.policy.paused", "autonomy.policy.resumed",
    "autonomy.policy.paused", "autonomy.policy.resumed"]);
  expect(new Set(transitions().map(row => row.idempotency_key)).size).toBe(4);
  const events = transitions();
  await reopen();
  expect((await issue("pause", pause)).status).toBe(200);
  expect(store.getActivation(owner.grant.id)?.status).toBe("active");
  expect((await issue("resume", resume)).status).toBe(200);
  expect((await issue("resume", pause)).status).toBe(409);
  expect(transitions()).toEqual(events);
  expect(store.latestPolicy(owner.policy.id)?.status).toBe("active");
}, 30000);

for (const allowance of [1, 2, 3]) {
  test(`allowance ${allowance} preserves Reviewer denial across ticks and reopen without Developer replay`, async () => {
    const dir = project(), owner = activate([dir], allowance);
    const { task, id } = await prepare(owner, dir, allowance > 1);
    const target = missionStore.getMission(id)!.plan.tasks.at(-1)!.taskId;
    const sufficient = allowance === 3;
    await until(() => sufficient ? missionStore.getMission(id)?.status === "completed"
      : store.listDecisions(20).some(row => row.taskId === target && row.action === "run_qc" && row.verdict === "denied"));
    await scheduler.tickMission(id);
    await scheduler.tickMission(id);
    await reopen();
    const last = missionStore.getMission(id)!.plan.tasks.at(-1)!;
    expect(runs.listForTask(target).filter(run => !run.qcReviewId)).toHaveLength(1);
    expect(runs.listForTask(target).filter(run => !!run.qcReviewId)).toHaveLength(sufficient ? 1 : 0);
    if (allowance > 1) expect(tasks.get(task)?.column).toBe("done");
    if (sufficient) {
      expect(tasks.get(target)?.column).toBe("done");
      expect(tasks.get(target)?.qcState?.latestVerdict).toBe("PASS");
    } else {
      expect(last.phase).toBe("blocked");
      expect(last.blockedStage).toBe("reviewer");
      expect(last.phaseReason).toMatch(/launch budget.*exhausted/i);
      expect(last.reviewerRecovery).toBe("manual-review");
      expect(last.phaseReason).toMatch(/manual review/i);
      expect(tasks.get(target)?.column).toBe("review");
      expect(last.phaseReason).not.toMatch(/already consumed/i);
      expect(tasks.get(target)?.column).not.toBe("done");
      expect(missionStore.listActiveReservations(id)).toEqual([]);
    }
  }, 30000);
}

test("Owner acceptance after a manual Reviewer pass releases a budget-blocked mission without replay", async () => {
  const dir = project(), owner = activate([dir], 1);
  const { id, task } = await prepare(owner, dir);
  await until(() => plan(id).reviewerRecovery === "manual-review");
  const qc = await import("../task-quality-control.ts");
  await scheduler.onOwnerTaskDone(task);
  expect(plan(id).phase).toBe("blocked");
  const review = qc.prepareQcReview({ taskId: task, reviewerHarness: account.harnessId, reviewerModel: "haiku-4.5" });
  const started = await qc.startQcReview(review.review.id);
  expect("error" in started).toBe(false);
  await until(() => taskQualityReviews.get(review.review.id)?.status === "complete");
  expect(taskQualityReviews.get(review.review.id)?.verdict).toBe("PASS");
  await scheduler.tickMission(id);
  expect(plan(id).phase).toBe("blocked");
  expect(qc.acceptAuthorizedTaskDone(task).ok).toBe(true);
  await scheduler.onOwnerTaskDone(task);
  expect(plan(id).phase).toBe("completed");
  expect(plan(id).reviewerRecovery).toBeUndefined();
  expect(plan(id).qcReviewId).toBe(review.review.id);
  await reopen();
  expect(missionStore.getMission(id)?.status).toBe("completed");
  expect(runs.listForTask(task)).toHaveLength(2);
  expect(store.countLaunches(owner.grant.id)).toEqual({ used: 1, inFlight: 0 });
}, 30000);

test("restart settles an ordinary mission's successful Reviewer without launching again", async () => {
  const dir = project(), owner = activate([dir]);
  const getReview = taskQualityReviews.get;
  const update = missionStore.updateReservationStatus;
  let persistedBeforeLaunch = false;
  missionStore.updateReservationStatus = function (taskId, status, details) {
    update.call(this, taskId, status, details);
    const slot = this.getReservation(taskId);
    if (status === "qc_running" && details?.runId && slot?.projectPath === dir) {
      const saved = plan(slot.missionId);
      persistedBeforeLaunch = saved.phase === "qc_running" && saved.qcReviewId === slot.qcReviewId;
    }
  };
  let callbackLost = false;
  // The fake worker still persists the real transcript and exit. Hide its review from the callback only.
  taskQualityReviews.get = key => {
    const review = getReview(key);
    if (review?.projectPath === dir && review.status === "running" && review.reviewRunId &&
        runs.get(review.reviewRunId)?.status === "succeeded") {
      callbackLost = true;
      return null;
    }
    return review;
  };
  try {
    const { task, id } = await prepare(owner, dir);
    interruptedReviewerMission = id;
    await until(() => callbackLost && plan(id).phase === "qc_running" && !scheduler.isTickingMission(id));
    const reviewId = plan(id).qcReviewId!;
    expect(getReview(reviewId)?.status).toBe("running");
    expect(persistedBeforeLaunch).toBe(true);
    taskQualityReviews.get = getReview;
    await reopen();
    expect(getReview(reviewId)).toMatchObject({ status: "complete", verdict: "PASS" });
    expect(tasks.get(task)?.column).toBe("done");
    expect(missionStore.getMission(id)?.status).toBe("completed");
    await reopen();
    expect(missionStore.listActiveReservations(id)).toHaveLength(0);
    expect(store.countLaunches(owner.grant.id)).toEqual({ used: 1, inFlight: 0 });
    expect(runs.listForTask(task)).toHaveLength(2);
  } finally {
    missionStore.updateReservationStatus = update;
    taskQualityReviews.get = getReview;
  }
}, 30000);

test("restart settles a stopped terminal Reviewer when its QC callback was lost", async () => {
  const dir = project(), owner = activate([dir]);
  process.env.AGETOR_FAKE_QC_DELAY_MS = held;
  const { task, id } = await prepare(owner, dir);
  await until(() => plan(id).phase === "qc_running");
  const reviewId = plan(id).qcReviewId!;
  const reviewer = taskQualityReviews.get(reviewId)!.reviewRunId!;
  const saved = JSON.parse(taskQualityReviews.get(reviewId)!.savedTaskJson);
  const complete = taskQualityReviews.complete;
  try {
    // Model the durable boundary after the run's terminal write but before QC settlement.
    taskQualityReviews.complete = (key, patch) => {
      if (key !== reviewId) complete(key, patch);
    };
    await scheduler.cancelMission(id);
    await until(() => runs.get(reviewer)?.status === "cancelled");
    expect(taskQualityReviews.get(reviewId)?.status).toBe("running");
    // A new process has only durable state, with no original completion handler.
    await reopen();
    expect(taskQualityReviews.get(reviewId)).toMatchObject({ status: "complete", verdict: null });
  } finally {
    taskQualityReviews.complete = complete;
  }
  await scheduler.recoverOrchestrationMissions();
  await scheduler.recoverOrchestrationMissions();
  expect(taskQualityReviews.get(reviewId)).toMatchObject({ status: "complete", verdict: null });
  expect(tasks.get(task)).toMatchObject({ column: "blocked", agent: saved.agent, model: saved.model });
  expect(tasks.get(task)?.qcState?.activeReviewId).toBeNull();
  expect(plan(id).phase).toBe("cancelled");
  expect(missionStore.listActiveReservations(id)).toEqual([]);
  expect(store.countLaunches(owner.grant.id)).toEqual({ used: 1, inFlight: 0 });
  expect(runs.listForTask(task)).toHaveLength(2);
  await reopen();
}, 30000);

for (const disposition of ["changed operation", "lost slot", "replacement slot"] as const) {
  test(`objective Developer launch delayed failure respects a ${disposition}`, async () => {
    const { MissionScheduler } = await import("../orchestration/mission-scheduler.ts");
    const { mission, grant } = await objective("policy");
    const { id } = mission;
    const { taskId } = plan(id);
    let replacement: string = crypto.randomUUID();
    let replacementSlot: string | undefined;
    let rejectedRecording = false;
    let calls = 0;
    const delayed = new MissionScheduler(missionStore, {
      launch: async ({ executionId, employeeRunId, onRunRecorded }) => {
        calls++;
        if (disposition === "changed operation") {
          db.run("UPDATE objective_mission_tasks SET operation_id = ? WHERE task_id = ?", [replacement, taskId]);
        } else if (disposition === "replacement slot") {
          replacement = employeeRunId;
          const previous = missionStore.getReservation(taskId)!;
          missionStore.releaseTaskReservation(taskId);
          replacementSlot = missionStore.createReservation({ ...previous, status: "starting" }).id;
          try {
            db.transaction(() => onRunRecorded!(crypto.randomUUID())).immediate();
          } catch (error) {
            rejectedRecording = error instanceof Error && /reservation/i.test(error.message);
          }
        } else {
          missionStore.releaseTaskReservation(taskId);
        }
        return { kind: "start-failed", executionId, error: "Fixture refused startup" };
      },
    });
    await delayed.tickMission(id);
    await until(() => !!db.query("SELECT 1 FROM employee_executions WHERE task_id = ? AND status = 'start-failed'").get(taskId));
    await delayed.tickMission(id);
    expect(calls).toBe(1);
    expect(runs.listForTask(taskId)).toEqual([]);
    if (disposition !== "lost slot") {
      expect(db.query("SELECT operation_id FROM objective_mission_tasks WHERE task_id = ?").get(taskId))
        .toEqual({ operation_id: replacement });
      expect(plan(id).phase).toBe("starting");
      expect(missionStore.getReservation(taskId)?.status).toBe("starting");
      expect(store.countLaunches(grant!.id).inFlight).toBe(1);
      if (disposition === "replacement slot") {
        expect(rejectedRecording).toBe(true);
        expect(missionStore.getReservation(taskId)).toMatchObject({ id: replacementSlot, runId: null });
      }
    } else {
      expect(plan(id)).toMatchObject({ phase: "awaiting_owner", recovery: "interrupted-launch" });
      expect(store.countLaunches(grant!.id)).toEqual({ used: 0, inFlight: 0 });
    }
    await delayed.cancelMission(id);
    expect(store.countLaunches(grant!.id)).toEqual({ used: 0, inFlight: 0 });
  }, 30000);
}
