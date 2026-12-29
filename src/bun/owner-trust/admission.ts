/**
 * Live checks that an Owner proof must still pass.
 * The proof does not replace project, policy, account, or sandbox checks.
 */
import type { Database } from "bun:sqlite";
import { isBlockedProvider, policyCoversTarget } from "../../shared/autonomy-policy.ts";
import { computeMissionPlanDigest } from "../../shared/orchestration/plan-digest.ts";
import type { OwnerOperation } from "../../shared/owner-trust/protocol.ts";
import { canonicalize, sha256Hex } from "../../shared/owner-trust/protocol.ts";
import { explainBinding } from "../multiaccount/binding.ts";
import { checkProjectLaunchAdmission } from "../project-lifecycle.ts";
import { authorizeAutonomyAction, inspectAutonomyAction, type AuthorizeInput } from "../autonomy/policy-engine.ts";
import { autonomyPolicyStore } from "../autonomy/policy-store.ts";
import { db, tasks } from "../db.ts";
import { MissionStore, missionStore } from "../orchestration/mission-store.ts";
import { taskAvailabilityFor } from "../task-availability.ts";

export interface AdmissionFacts {
  emergencyStopped: boolean;
  projectPaused: boolean;
  missionPaused: boolean;
  missionRevision: string | null;
  missionStale?: boolean;
  taskStateDigest: string | null;
  accountBound: boolean;
  providerBlocked: boolean;
  routerEligible: boolean;
  sandboxAllows: boolean;
  policyStatus: "none" | "active" | "paused" | "revoked" | "expired";
  policyRevision: string | null;
  policyDigest: string | null;
  envelopeAllows: boolean;
  concurrencyAllowed: boolean;
  budgetAllowed: boolean;
  completedRun: boolean;
  scheduledNotYetAvailable?: boolean;
  scheduledAvailableFromUtc?: string | null;
  reason: string;
}

/**
 * Registered by the hands-off authorization module. A project envelope is admitted only when this process built it
 * for the project's saved policy and the policy is still inside it. Registration (not an import) avoids a cycle.
 */
export type EnvelopeAdmission = (operation: OwnerOperation) => { ok: true } | { ok: false; reason: string };
let envelopeAdmission: EnvelopeAdmission | null = null;
export function registerEnvelopeAdmission(fn: EnvelopeAdmission | null): void { envelopeAdmission = fn; }

export function taskBindingDigest(task: { id: string; prompt: string; workdir: string; column: string }): string {
  return sha256Hex(canonicalize({ column: task.column, id: task.id, prompt: task.prompt, workdir: task.workdir }));
}

const staleMission = {
  ok: false, code: "owner-mission-stale",
  reason: "The mission revision, task assignment or launch reservation changed. Review the operation again.",
} as const;

/** A preview can inspect an idle stage. A launch must own its exact operation and slot. */
export function missionContextForTask(
  database: Database,
  taskId: string,
  projectPath: string,
  launch?: Pick<OwnerOperation, "attemptId" | "role"> & { runId?: string },
) {
  const standalone = { ok: true, id: "none", title: "", revision: "none", digest: sha256Hex("none") } as const;
  try {
    // A standalone Settings preview can also be built from a task-only database.
    if (!launch && !database.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'orchestration_missions'").get()) {
      return standalone;
    }
    const store = new MissionStore(database);
    const owner = database.query<{ mission_id: string; operation_id: string | null }, [string]>(
      "SELECT mission_id, operation_id FROM objective_mission_tasks WHERE task_id = ?",
    ).get(taskId);
    const slot = store.getReservation(taskId);
    const active = slot && !["released", "failed", "cancelled"].includes(slot.status) ? slot : null;
    if (owner && active && owner.mission_id !== active.missionId) return staleMission;
    let id = owner?.mission_id ?? active?.missionId;
    if (!id) {
      // Older supervised plans have no ownership row between stages. Exact
      // task membership is authoritative only when there is one such plan.
      const matches = database.query<{ id: string }, [string]>(
        `SELECT m.id FROM orchestration_missions m
         WHERE m.status IN ('authorized', 'running', 'paused') AND EXISTS (
           SELECT 1 FROM json_each(m.plan_json, '$.tasks') AS stage
           WHERE json_extract(stage.value, '$.taskId') = ?
         )`,
      ).all(taskId);
      if (matches.length === 0) return standalone;
      if (matches.length !== 1) return staleMission;
      id = matches[0]!.id;
    }
    const mission = store.getMission(id);
    if (!mission || Boolean(mission.plan.objective) !== Boolean(owner)) return staleMission;
    const stages = mission.plan.tasks.filter(stage => stage.taskId === taskId);
    if (stages.length !== 1 || stages[0]!.projectPath !== projectPath ||
      !Number.isSafeInteger(mission.revision) || mission.revision < 1 ||
      computeMissionPlanDigest(mission.plan) !== mission.planDigest) return staleMission;
    if (launch) {
      if (mission.status !== "running" || mission.authorization?.digest !== mission.planDigest) return staleMission;
      if (owner && (!active || owner.operation_id !== launch.attemptId)) return staleMission;
      if (active) {
        if (active.projectPath !== projectPath || (active.runId && active.runId !== launch.runId)) return staleMission;
        if (launch.role === "reviewer") {
          if (active.status !== "qc_running" || active.qcReviewId !== launch.attemptId) return staleMission;
        } else if (active.status !== "starting" && !(active.status === "running" && launch.runId)) return staleMission;
      }
    }
    // The protocol uses the plan digest as missionRevision. Bind the numeric
    // revision too, even when a re-approved plan has identical content. The
    // same reservation advances from starting to running in the run transaction.
    const digest = sha256Hex(canonicalize({
      id, planDigest: mission.planDigest, revision: mission.revision, operationId: owner?.operation_id ?? null,
      reservation: active ? {
        id: active.id, employeeId: active.employeeId, accountId: active.accountId ?? null,
        harnessId: active.harnessId, modelId: active.modelId, reviewId: active.qcReviewId ?? null,
      } : null,
    }));
    return { ok: true, id, title: mission.title, revision: mission.planDigest, digest } as const;
  } catch {
    // A missing or unreadable ownership record cannot turn a mission into an independent launch.
    return staleMission;
  }
}

export type LaunchMission = Pick<OwnerOperation,
  "taskId" | "projectPath" | "attemptId" | "role" | "missionId" | "missionRevision" | "missionStateDigest">;

export function verifyLaunchMission(database: Database, operation: LaunchMission, runId?: string) {
  if (operation.role === "head-of-pm") return null;
  const current = missionContextForTask(database, operation.taskId, operation.projectPath, {
    role: operation.role, attemptId: operation.attemptId, runId,
  });
  return current.ok && current.id === operation.missionId && current.revision === operation.missionRevision &&
    current.digest === operation.missionStateDigest ? null : staleMission;
}

export function loadAdmissionFacts(operation: OwnerOperation, reserveLaunch = true): AdmissionFacts {
  const emergency = autonomyPolicyStore.readEmergency().active;
  if (operation.kind === "project-envelope") {
    const check = envelopeAdmission ? envelopeAdmission(operation) : { ok: false as const, reason: "Project authorization is not available in this process." };
    return {
      emergencyStopped: emergency, projectPaused: false, missionPaused: false, missionRevision: null, taskStateDigest: null,
      accountBound: true, providerBlocked: false, routerEligible: true, sandboxAllows: true, policyStatus: "none",
      policyRevision: null, policyDigest: null, envelopeAllows: check.ok, concurrencyAllowed: true, budgetAllowed: true,
      completedRun: false, reason: check.ok ? "The project envelope matches the saved policy." : check.reason,
    };
  }
  const project = checkProjectLaunchAdmission(operation.projectPath);
  const mission = operation.missionId ? missionStore.getMission(operation.missionId) : null;
  const task = operation.taskId !== "policy-envelope" ? tasks.get(operation.taskId) : null;
  const blocked = isBlockedProvider(operation.providerId, operation.modelId);
  const binding = operation.providerId === "policy-envelope"
    ? { ok: true as const }
    : explainBinding({
      harnessId: operation.harnessId,
      accountId: operation.accountId,
      modelId: operation.modelId,
      mode: operation.mode,
      provider: operation.providerId,
    });
  const accessAllows = !task
    || (task.accessMode !== "full-computer"
      && (task.accessMode !== "isolated" || (operation.providerId === "codex" && operation.mode !== "full-access" && !task.pipelineId)));
  const sandboxAllows = accessAllows && (operation.kind === "bounded-mission"
    ? !operation.terminalAllowed && !operation.browserAllowed && !operation.computerUseAllowed && !operation.gitPublish && !operation.deploymentAllowed
    : ((operation.role === "reviewer" || operation.role === "head-of-pm") ? operation.filesystem === "read-only" : operation.filesystem === "workspace-write")
      && (operation.role !== "head-of-pm" || !operation.gitRead)
      && !operation.terminalAllowed && !operation.browserAllowed && !operation.computerUseAllowed && !operation.gitPublish && !operation.deploymentAllowed);
  const activations = autonomyPolicyStore.listActivations();
  const covering = operation.kind === "bounded-mission"
    ? activations.flatMap((activation) => {
      const policy = autonomyPolicyStore.policyRevision(activation.policyId, activation.revision);
      if (!policy || policy.digest !== operation.envelopeDigest || String(policy.revision) !== operation.policyRevision) return [];
      return [{ activation, policy }];
    })
    : operation.role === "head-of-pm"
      ? []
      : activations.flatMap((activation) => {
        const policy = autonomyPolicyStore.policyRevision(activation.policyId, activation.revision);
        if (!policy || !policyCoversTarget(policy.body, { projectPath: operation.projectPath, taskId: operation.taskId })) return [];
        return [{ activation, policy }];
      });
  const open = covering.find((row) => row.activation.status === "active") ?? covering[0] ?? null;
  let envelopeAllows = operation.kind !== "bounded-mission";
  let reservation: AuthorizeInput | undefined;
  let concurrencyAllowed = true;
  let budgetAllowed = true;
  let policyStatus: AdmissionFacts["policyStatus"] = "none";
  let reason = operation.kind === "bounded-mission"
    ? "No active policy matches this bounded mission."
    : "No autonomy policy covers this operation. The Owner proof is the supervised authorization.";
  if (open) {
    policyStatus = open.activation.status === "active" || open.activation.status === "paused" || open.activation.status === "revoked" || open.activation.status === "expired"
      ? open.activation.status
      : "none";
    if (operation.kind !== "bounded-mission" && operation.role !== "head-of-pm") {
      const input: AuthorizeInput = {
        target: {
          projectPath: operation.projectPath,
          taskId: operation.taskId,
          role: operation.role,
          provider: operation.providerId,
          model: operation.modelId,
          accountId: operation.accountId,
          action: operation.role === "reviewer" ? "run_qc" : "launch_task",
        },
        missionId: operation.missionId,
        targetKey: `owner-trust:${operation.requestId}`,
      };
      const decision = inspectAutonomyAction(input);
      if (reserveLaunch && decision.allow) reservation = input;
      envelopeAllows = decision.allow;
      concurrencyAllowed = decision.allow || !/concurrency/i.test(decision.reason);
      budgetAllowed = decision.allow || !/budget|spending|cap/i.test(decision.reason);
      reason = decision.reason;
      if (!decision.allow && /concurrency/i.test(decision.reason)) envelopeAllows = true;
      if (!decision.allow && /budget|spending|cap/i.test(decision.reason)) envelopeAllows = true;
    } else if (operation.kind === "bounded-mission") {
      envelopeAllows = open.policy.digest === operation.envelopeDigest && String(open.policy.revision) === operation.policyRevision;
      budgetAllowed = open.policy.body.spending.requireEnforceableCap !== true;
      reason = envelopeAllows ? "The bounded mission matches the active policy." : "The bounded mission does not match the active policy.";
    }
  }
  const run = operation.runId && operation.runId !== "policy-envelope"
    ? db.query<{ status: string }, [string]>("SELECT status FROM runs WHERE id = ?").get(operation.runId)
    : null;
  const availability = task && operation.role === "developer" ? taskAvailabilityFor(task) : null;
  const facts: AdmissionFacts = {
    emergencyStopped: emergency,
    projectPaused: !project.allowed,
    missionPaused: mission?.status === "paused" || mission?.status === "cancelled",
    missionRevision: mission ? mission.planDigest : null,
    missionStale: operation.kind === "single-operation" && operation.externalProcess && Boolean(verifyLaunchMission(db, operation)),
    taskStateDigest: task ? taskBindingDigest({ id: task.id, prompt: task.prompt, workdir: task.workdir, column: task.column }) : null,
    accountBound: binding.ok,
    providerBlocked: Boolean(blocked),
    routerEligible: binding.ok && !blocked,
    sandboxAllows,
    policyStatus,
    policyRevision: open ? String(open.policy.revision) : null,
    policyDigest: open ? open.policy.digest : null,
    envelopeAllows,
    concurrencyAllowed,
    budgetAllowed,
    completedRun: run?.status === "succeeded" || run?.status === "failed" || run?.status === "cancelled",
    scheduledNotYetAvailable: availability ? !availability.available : false,
    scheduledAvailableFromUtc: availability?.availableFromUtc ?? null,
    reason,
  };
  // A stale or otherwise refused operation must not use a launch or hold
  // a worker. Re-evaluate policy at reservation in case capacity changed.
  if (reservation && !admissionCode(operation, facts)) {
    const result = authorizeAutonomyAction(reservation);
    if (!result.decision.allow || !result.launch) {
      const reason = result.decision.allow
        ? "This policy reservation has already been used."
        : result.decision.reason;
      return {
        ...facts, reason, envelopeAllows: false,
        concurrencyAllowed: !/concurrency/i.test(reason),
        budgetAllowed: !/budget|spending|cap/i.test(reason),
      };
    }
  }
  return facts;
}

export function admissionCode(operation: OwnerOperation, facts: AdmissionFacts): { code: string; reason: string } | null {
  if (facts.emergencyStopped) return { code: "owner-emergency-stop", reason: "Emergency stop is active. The Owner proof does not override it." };
  if (facts.projectPaused) return { code: "owner-project-paused", reason: "The project is not running. The Owner proof does not start it." };
  if (facts.scheduledNotYetAvailable) {
    return { code: "scheduled-not-yet-available", reason: `Task is scheduled to be available from ${facts.scheduledAvailableFromUtc ?? "a future time"}. Waiting for scheduled time.` };
  }
  if (facts.missionPaused) return { code: "owner-mission-paused", reason: "The mission is paused or cancelled." };
  if (facts.providerBlocked) return { code: "owner-provider-blocked", reason: "This provider stays blocked." };
  if (!facts.accountBound) return { code: "owner-account-unbound", reason: facts.reason || "The account binding does not match this operation." };
  if (!facts.routerEligible) return { code: "owner-router-ineligible", reason: facts.reason || "The router did not select this account and model." };
  if (!facts.sandboxAllows) return { code: "owner-sandbox", reason: "The operation asks for filesystem or process permissions outside the sandbox." };
  if (facts.completedRun) return { code: "owner-run-completed", reason: "That run id already finished. It is not launched again." };
  if (facts.missionStale || (facts.missionRevision && operation.missionRevision !== facts.missionRevision)) {
    return { code: "owner-mission-stale", reason: "The mission revision changed after this approval was signed." };
  }
  if (facts.taskStateDigest && operation.taskStateDigest !== facts.taskStateDigest) {
    return { code: "owner-task-stale", reason: "The task changed after this approval was signed." };
  }
  if (facts.policyStatus === "revoked") return { code: "owner-policy-revoked", reason: "The autonomy policy is revoked." };
  if (facts.policyStatus === "expired") return { code: "owner-policy-expired", reason: "The autonomy policy is expired." };
  if (facts.policyStatus === "paused") return { code: "owner-policy-paused", reason: "The autonomy policy is paused." };
  if (facts.policyRevision && operation.policyRevision !== facts.policyRevision) {
    return { code: "owner-policy-stale", reason: "The policy revision changed after this approval was signed." };
  }
  if (facts.policyDigest && operation.envelopeDigest !== "none" && operation.envelopeDigest !== facts.policyDigest && operation.kind === "bounded-mission") {
    return { code: "owner-policy-stale", reason: "The policy digest changed after this approval was signed." };
  }
  if (!facts.concurrencyAllowed) return { code: "owner-concurrency", reason: "The concurrency limit is full. The Owner proof does not add a slot." };
  if (!facts.budgetAllowed) return { code: "owner-budget", reason: "The launch budget or spending rule refuses this operation." };
  if (!facts.envelopeAllows) return { code: "owner-envelope", reason: facts.reason || "The operation is outside the approved autonomy envelope." };
  return null;
}
