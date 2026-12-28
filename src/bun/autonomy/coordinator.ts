/**
 * Head of PM autonomy coordinator.
 * One Owner activation prepares a mission through the existing scheduler.
 * Later ticks only consume that activation.
 */
import { randomUUID } from "node:crypto";
import { AssignmentCore } from "../assignment-core.ts";
import { EmployeeCore } from "../employee-core.ts";
import { db, tasks } from "../db.ts";
import { prepareTaskCreation, isTaskRunLive, cancelRun } from "../orchestrator.ts";
import { missionScheduler } from "../orchestration/mission-scheduler.ts";
import { requestMissionStop, settleMissionStops } from "../orchestration/mission-stop.ts";
import { missionStore } from "../orchestration/mission-store.ts";
import { routerV2Service } from "../router-v2/router-v2-service.ts";
import { isBlockedProvider, missionSummaryFromFacts, type AutonomyPolicyBody } from "../../shared/autonomy-policy.ts";
import { explainBinding } from "../multiaccount/binding.ts";
import { autonomyEnvelopeOverride } from "../orchestration/mission-resource.ts";
import { DEFAULT_PRESET_WEIGHTS } from "../../shared/router-v2/types.ts";
import type { DependencyCondition, MissionTaskPriority } from "../../shared/orchestration/types.ts";
import { validatePlanDependencies } from "../../shared/orchestration/dependency-engine.ts";
import { autonomyPolicyStore, policyTransaction } from "./policy-store.ts";
import {
  AutonomyPolicyError,
  authorizeAutonomyAction,
  autonomyNow,
  expireDuePolicies,
} from "./policy-engine.ts";

export interface MissionProposal {
  title: string;
  prompt?: string;
  projectPath: string;
  clusterId?: string;
  specialistRole?: string;
  priority?: MissionTaskPriority;
  taskId?: string;
  dependsOnTitles?: Array<{ title: string; condition?: DependencyCondition }>;
}

export interface PrepareAutonomousMissionInput {
  policyId: string;
  title: string;
  goal: string;
  proposals: MissionProposal[];
}

const MAX_PLAN_NOTES = 3;

function policyOrThrow(policyId: string) {
  const open = autonomyPolicyStore.openForPolicy(policyId)[0];
  const policy = open ? autonomyPolicyStore.policyRevision(policyId, open.revision) : autonomyPolicyStore.latestPolicy(policyId);
  if (!policy) throw new AutonomyPolicyError("Policy not found.", 404);
  const activation = autonomyPolicyStore.activationForPolicy(policy.id, policy.revision);
  if (!activation || activation.status !== "active") throw new AutonomyPolicyError("Full and autonomous execution require an active Owner policy.", 409);
  if (activation.digest !== policy.digest) throw new AutonomyPolicyError("Activation does not match the policy revision.", 409);
  if (autonomyNow() >= activation.expiresAt) throw new AutonomyPolicyError("The Owner policy is expired.", 409);
  if (autonomyPolicyStore.readEmergency().active) throw new AutonomyPolicyError("Emergency stop is active.", 409);
  return { policy, activation, body: policy.body };
}

function assertInside(body: AutonomyPolicyBody, projectPath: string): void {
  if (!body.projects.includes(projectPath)) {
    throw new AutonomyPolicyError(`Project ${projectPath} is outside the Owner policy. A broader plan cannot add it.`, 409);
  }
}

function selectResource(body: AutonomyPolicyBody, projectPath: string, taskId: string, role: string) {
  const preset = body.routerPreset;
  const envelope = autonomyEnvelopeOverride(body);
  const evaluation = routerV2Service.evaluateTaskSync(
    { taskId, projectId: projectPath, role: role === "reviewer" ? "reviewer" : "developer", title: taskId },
    {
      policyOverride: {
        ...envelope,
        preset,
        weights: DEFAULT_PRESET_WEIGHTS[preset],
        constraints: { ...envelope.constraints },
      },
    },
  );
  const eligible = evaluation.eligible.filter((candidate) => {
    if (isBlockedProvider(candidate.harnessId, candidate.modelId) || isBlockedProvider(candidate.kind, candidate.modelId)) return false;
    const providerOk = body.providers.includes(candidate.harnessId.toLowerCase()) || body.providers.includes(candidate.kind.toLowerCase());
    const modelOk = body.models.includes(candidate.modelId);
    const accountOk = candidate.accountId ? body.accounts.includes(candidate.accountId) : body.allowUnscopedAccount;
    return providerOk && modelOk && accountOk;
  });
  const selected = eligible[0];
  if (!selected) {
    throw new AutonomyPolicyError(
      `Router 2.0 has no eligible ${role} resource inside the Owner policy for ${projectPath}. No model outside the policy was substituted.`,
      409,
    );
  }
  const decision = authorizeAutonomyAction({
    targetKey: `select_model:${taskId}:${role}`,
    target: {
      action: "select_model",
      projectPath,
      taskId,
      role,
      provider: selected.kind || selected.harnessId,
      model: selected.modelId,
      accountId: selected.accountId,
    },
    routerRecommended: true,
  });
  if (!decision.decision.allow) throw new AutonomyPolicyError(decision.decision.reason, 409);
  const binding = explainBinding({
    harnessId: selected.harnessId,
    accountId: selected.accountId,
    modelId: selected.modelId,
    mode: selected.mode,
    provider: selected.kind,
  });
  if (!binding.ok) throw new AutonomyPolicyError(`${binding.reason} No unapproved profile was substituted.`, 409);
  return selected;
}

export class MissingMissionDependencyError extends AutonomyPolicyError {
  constructor(readonly dependency: string) {
    super(`Dependency “${dependency}” is not in this mission.`);
  }
}

function proposalGraph(input: PrepareAutonomousMissionInput, body: AutonomyPolicyBody) {
  if (!input.title?.trim() || !input.goal?.trim()) throw new AutonomyPolicyError("Mission title and goal are required.");
  if (!Array.isArray(input.proposals) || !input.proposals.length) throw new AutonomyPolicyError("A mission needs at least one proposed task.");
  const names = new Map<string, { taskId: string; projectPath: string }>();
  const ids = new Set<string>();
  const nodes = input.proposals.map(proposal => {
    const title = proposal.title?.trim();
    if (!title || names.has(title)) throw new AutonomyPolicyError("Each proposed task needs a distinct, nonempty title.");
    assertInside(body, proposal.projectPath);
    const role = (proposal.specialistRole ?? "developer").trim().toLowerCase();
    if (!body.specialistRoles.includes(role)) throw new AutonomyPolicyError(`Role ${role} is not allowed by the Owner policy.`, 409);
    const taskId = proposal.taskId ?? randomUUID();
    if (!taskId.trim() || ids.has(taskId)) throw new AutonomyPolicyError("A task may appear only once in a mission.");
    ids.add(taskId);
    if (proposal.taskId) requireTaskInProject(taskId, proposal.projectPath);
    names.set(title, { taskId, projectPath: proposal.projectPath });
    return { ...proposal, title, taskId, role, create: !proposal.taskId };
  });
  const graph = nodes.map(node => ({
    ...node,
    dependencies: (node.dependsOnTitles ?? []).map(dependency => {
      const target = names.get(dependency.title.trim());
      if (!target) throw new MissingMissionDependencyError(dependency.title.trim());
      const condition = dependency.condition ?? "qc_pass";
      if (!["done", "qc_pass", "awaiting_owner"].includes(condition)) throw new AutonomyPolicyError("Unknown dependency condition.");
      return { ...target, condition };
    }),
  }));
  const validation = validatePlanDependencies(graph);
  if (!validation.valid) throw new AutonomyPolicyError(validation.errors.join(" "));
  return graph;
}

function requireTaskInProject(id: string, path: string) {
  const existing = tasks.get(id);
  if (!existing) throw new AutonomyPolicyError(`Task ${id} was not found.`, 404);
  if (existing.workdir !== path && existing.ownerProjectPath !== path) {
    throw new AutonomyPolicyError(`Task ${id} is not in an authorized project.`, 409);
  }
}

export async function prepareAutonomousMission(input: PrepareAutonomousMissionInput) {
  const { policy, activation, body } = policyOrThrow(input.policyId);
  if (body.mode === "supervised") {
    throw new AutonomyPolicyError("Supervised mode keeps per-step Owner approval. It does not auto-dispatch a mission.", 409);
  }
  const graph = proposalGraph(input, body);
  const paths = [...new Set(graph.map(task => task.projectPath))];
  const checkPlan = () => {
    for (const projectPath of paths) {
      const result = authorizeAutonomyAction({
        requiredActivationId: activation.id,
        target: { action: "plan_task", projectPath, role: "head", provider: body.providers[0], model: body.models[0] },
      });
      if (!result.decision.allow) throw new AutonomyPolicyError(result.decision.reason, 409);
    }
  };
  checkPlan();

  let brainCitations: string[] = [];
  const brain = authorizeAutonomyAction({
    requiredActivationId: activation.id,
    target: {
      action: "retrieve_brain",
      projectPath: input.proposals[0]!.projectPath,
      role: "head",
      provider: body.providers[0],
      model: body.models[0],
    },
  });
  if (brain.decision.allow) {
    try {
      const { queryHeadBrainMemories } = await import("../head-brain-retrieval.ts");
      const { brainProposalStore } = await import("../brain-proposals.ts");
      const retrieved = await queryHeadBrainMemories(
        { scope: { kind: "workspace" }, label: "workspace", projectPath: null, projectAddedAt: null, clusterId: null },
        input.goal,
        brainProposalStore(),
        { maxMemories: 4 },
      );
      brainCitations = retrieved.hits
        .filter((hit) => hit.memory.scope.kind === "project" && body.projects.includes(hit.memory.scope.id))
        .map((hit) => hit.memory.id);
    } catch {
      brainCitations = [];
    }
  }

  // Finish all asynchronous validation before the first task, employee or assignment write.
  const staged = await Promise.all(graph.map(async proposal => {
    const selected = selectResource(body, proposal.projectPath, proposal.taskId, proposal.role);
    const prepared = proposal.create ? await prepareTaskCreation({
      title: proposal.title, prompt: proposal.prompt ?? proposal.title, workdir: proposal.projectPath,
      isolation: "none", column: "ready", agent: selected.harnessId, model: selected.modelId, mode: "auto",
    }, { reservedTask: { id: proposal.taskId, beforeInsert() {} } }) : null;
    if (prepared && "error" in prepared) throw new AutonomyPolicyError(prepared.error, 409);
    return { ...proposal, selected, prepared };
  }));

  const started = policyTransaction(() => {
    checkPlan();
    const assignments = new AssignmentCore(db);
    for (const proposal of staged) {
      const { taskId, selected, prepared, role } = proposal;
      const target = { projectPath: proposal.projectPath, clusterId: proposal.clusterId, taskId, role,
        provider: selected.kind || selected.harnessId, model: selected.modelId, accountId: selected.accountId };
      for (const action of ["select_model", "create_task", "assign_specialist"] as const) {
        if (action === "create_task" && !prepared) continue;
        const result = authorizeAutonomyAction({
          requiredActivationId: activation.id, target: { ...target, action }, targetKey: `${action}:${taskId}`,
        });
        if (!result.decision.allow) throw new AutonomyPolicyError(result.decision.reason, 409);
      }
      if (prepared) prepared.commit();
      else requireTaskInProject(taskId, proposal.projectPath);
      let worker = db.query<{ id: string }, [string]>(
        `SELECT id FROM ai_employees WHERE kind = 'worker' AND status = 'active' AND project_path = ? LIMIT 1`,
      ).get(proposal.projectPath);
      if (!worker) {
        const createdWorker = new EmployeeCore(db).createWorker({
          name: `Specialist ${proposal.projectPath.split("/").pop()}`,
          jobTitle: role === "reviewer" ? "Reviewer" : "Developer",
          projectPath: proposal.projectPath,
        });
        worker = { id: createdWorker.id };
      }
      if (worker) {
        try {
          assignments.assign(taskId, worker.id);
        } catch (error) {
          const message = error instanceof Error ? error.message : "Assignment failed.";
          if (!message.includes("already has a worker")) throw new AutonomyPolicyError(message, 409);
        }
      }
    }

    const mission = missionScheduler.admitAutonomousMission({
      title: input.title,
      goal: input.goal,
      clusterIds: [],
      projectPaths: paths,
      concurrencyLimits: {
        globalMax: Math.min(body.maxConcurrentWorkers, 8),
        perProjectMax: Math.min(body.maxConcurrentWorkers, 2),
        perAccountMax: Math.min(body.maxConcurrentWorkers, 3),
      },
      spendingLimitUsd: body.spending.limitUsd ?? undefined,
      policyOverride: {
        qcRequired: body.qc.required,
        autoResumeOnQcPass: false,
        maxRetriesPerTask: body.maxReworkAttempts,
      },
      tasks: staged.map(task => ({
        taskId: task.taskId, taskTitle: task.title, projectPath: task.projectPath, clusterId: task.clusterId,
        specialistRole: task.role, priority: task.priority ?? "normal", harnessId: task.selected.harnessId,
        modelId: task.selected.modelId, accountId: task.selected.accountId ?? undefined, mode: "auto",
        qcRequired: body.qc.required, dependencies: task.dependencies,
      })),
    });
    for (const projectPath of mission.projects) assertInside(body, projectPath);
    autonomyPolicyStore.upsertBinding({
      missionId: mission.id, policyId: policy.id, revision: policy.revision, activationId: activation.id,
      digest: policy.digest, mode: body.mode, outcome: "active", summary: null, emergencyTaskIds: [],
    });
    autonomyPolicyStore.journal("mission_prepared", {
      missionId: mission.id, policyId: policy.id, revision: policy.revision, brainCitations,
      planNotes: Math.min(MAX_PLAN_NOTES, brainCitations.length + 1),
    });
    return mission;
  });
  void missionScheduler.tickMission(started.id);
  return { mission: missionStore.getMission(started.id) ?? started, brainCitations, policyId: policy.id, revision: policy.revision };
}

export async function finalizeAutonomyTick(): Promise<void> {
  expireDuePolicies();
  const emergency = autonomyPolicyStore.readEmergency().active;
  for (const binding of autonomyPolicyStore.listBindings()) {
    const mission = missionStore.getMission(binding.missionId);
    if (!mission) continue;
    const activation = autonomyPolicyStore.getActivation(binding.activationId);
    if (activation && (activation.status === "expired" || autonomyNow() >= activation.expiresAt) && mission.status === "running") {
      missionScheduler.pauseMission(mission.id, "Policy expired").catch(() => undefined);
      autonomyPolicyStore.upsertBinding({ ...binding, outcome: "expired" });
      continue;
    }
    if (activation && activation.status === "revoked" && (mission.status === "running" || mission.status === "paused")) {
      await missionScheduler.cancelMission(mission.id, "Policy revoked");
      autonomyPolicyStore.upsertBinding({ ...binding, outcome: "cancelled" });
      continue;
    }
    if (emergency && mission.status === "running") {
      await missionScheduler.pauseMission(mission.id, "Emergency stop");
    }
    if (mission.status === "completed" || mission.status === "failed" || mission.status === "cancelled") {
      const summary = buildSummary(mission.id, binding.policyId, binding.revision);
      const outcome = mission.status === "completed" ? "completed" : mission.status === "cancelled" ? "cancelled" : "blocked";
      if (binding.outcome !== outcome || binding.summary !== summary) {
        autonomyPolicyStore.upsertBinding({ ...binding, outcome, summary });
      }
    }
  }
}

function buildSummary(missionId: string, policyId: string, revision: number): string {
  const mission = missionStore.getMission(missionId);
  if (!mission) return "Mission record is missing.";
  return missionSummaryFromFacts({
    title: mission.title,
    goal: mission.goal,
    policyId,
    revision,
    tasks: mission.plan.tasks.map((task) => {
      const row = tasks.get(task.taskId);
      return {
        title: task.taskTitle,
        phase: task.phase,
        column: row?.column ?? null,
        verdict: row?.qcState?.latestVerdict ?? null,
        projectPath: task.projectPath,
      };
    }),
    excludedUntouched: [],
  });
}

export async function emergencyStopAutonomy(reason: string): Promise<{ outstanding: string[] }> {
  // Record every exact run before the first await. A completed Developer and
  // its live Reviewer share a task id but must never share a stop target.
  const outstanding = db.transaction(() => {
    autonomyPolicyStore.writeEmergency(true, reason, []);
    const ids = new Set<string>();
    for (const mission of missionStore.listMissions()) {
      if (!["running", "paused"].includes(mission.status)) continue;
      if (!mission.plan.objective && !autonomyPolicyStore.getBinding(mission.id)) continue;
      if (mission.status === "running") void missionScheduler.pauseMission(mission.id, reason);
      for (const id of requestMissionStop(missionStore, mission.id, reason, true)) ids.add(id);
    }
    autonomyPolicyStore.cancelUnclaimed();
    autonomyPolicyStore.writeEmergency(true, reason, [...ids]);
    return [...ids];
  }).immediate();
  await Promise.allSettled(outstanding.map(id => cancelRun(id)));
  settleMissionStops(missionStore);
  try {
    const { cancelPendingPermissionRequests } = await import("../project-permissions.ts");
    cancelPendingPermissionRequests("Emergency stop withdrew this request.");
  } catch { /* nothing pending can start while the stop flag is set */ }
  try {
    // Hands-off runs: marked stopped first, then their live processes are asked to stop. Nothing resumes on its own.
    const { stopHandsoffForEmergency } = await import("../handsoff/driver.ts");
    outstanding.push(...(await stopHandsoffForEmergency(reason)).outstanding);
  } catch { /* the flag above already refuses every new launch */ }
  try {
    const { haltRecurringSubmissionsForEmergency } = await import("../recurring/scheduler.ts");
    haltRecurringSubmissionsForEmergency(reason);
  } catch { /* the flag above already refuses every new automatic submission */ }
  if (autonomyPolicyStore.readEmergency().active) autonomyPolicyStore.writeEmergency(true, reason, outstanding);
  const pending = autonomyPolicyStore.readEmergency().outstanding;
  autonomyPolicyStore.journal("emergency_stop", { reason, outstanding });
  try {
    const { ActivityJournalCore } = await import("../activity-journal-core.ts");
    const { db: database } = await import("../db.ts");
    new ActivityJournalCore(database).record({
      eventType: "autonomy.emergency.stopped",
      actorType: "owner",
      actorId: "owner",
      targetType: "company",
      targetId: "autonomy",
      idempotencyKey: `autonomy-emergency:${Date.now()}:${randomUUID()}`,
      payload: { policyId: "global", reasonCode: "emergency-stop", outstanding: outstanding.length },
    });
  } catch {
    // The recovery journal above is the durable record if the activity schema rejects a row.
  }
  return { outstanding: pending };
}

/**
 * What an active Emergency Stop did NOT stop: board tasks (including hidden pipeline steps) that are live right now and
 * whose run was not one the stop itself cancelled and is still waiting on. Autonomous work was cancelled; a task the
 * Owner started by hand is left running by design. A read, never a signal.
 */
export function runningTasksNotStopped(): number {
  const waitingOn = new Set(autonomyPolicyStore.readEmergency().outstanding);
  let count = 0;
  for (const task of tasks.list()) {
    if (!isTaskRunLive(task.id)) continue;
    if (task.runId && waitingOn.has(task.runId)) continue;
    count += 1;
  }
  return count;
}

export function clearEmergencyStop(): void {
  autonomyPolicyStore.writeEmergency(false, null, []);
  autonomyPolicyStore.journal("emergency_cleared", {});
}

export async function recoverAutonomy(): Promise<void> {
  const { recoverInterruptedPracticalTests } = await import("./observed-test.ts");
  recoverInterruptedPracticalTests();
  try {
    const { recoverProjectPermissionRequests } = await import("../project-permissions.ts");
    recoverProjectPermissionRequests();
  } catch { /* the request table is the durable record; the next read still shows it */ }
  settleMissionStops(missionStore);
  expireDuePolicies();
  autonomyPolicyStore.journal("restart", {
    emergency: autonomyPolicyStore.readEmergency().active,
    bindings: autonomyPolicyStore.listBindings().map((binding) => binding.missionId),
  });
  if (autonomyPolicyStore.readEmergency().active) return;
  await finalizeAutonomyTick();
}

let timer: ReturnType<typeof setTimeout> | null = null;
let loops = 0;

export function scheduleAutonomyTick(delayMs = 400): void {
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    void tickAutonomy().catch((error) => {
      console.warn("[autonomy] tick failed:", error instanceof Error ? error.message : error);
    });
  }, delayMs);
}

export async function tickAutonomy(): Promise<void> {
  loops += 1;
  if (loops > 500) return;
  await missionScheduler.tickAllRunningMissions();
  await finalizeAutonomyTick();
  const running = autonomyPolicyStore.listBindings().some((binding) => {
    const mission = missionStore.getMission(binding.missionId);
    return mission?.status === "running" && binding.outcome === "active";
  });
  if (running && !autonomyPolicyStore.readEmergency().active) scheduleAutonomyTick(500);
}

export function resetAutonomyLoopForTest(): void {
  loops = 0;
  if (timer) clearTimeout(timer);
  timer = null;
}
