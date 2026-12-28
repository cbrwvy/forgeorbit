/**
 * Owner-activated autonomy policy engine.
 * Mutations are owner-only. authorizeAction never creates or widens a policy.
 */
import { randomUUID } from "node:crypto";
import { ActivityJournalCore } from "../activity-journal-core.ts";
import { AccountCore } from "../account-core.ts";
import { db, harnesses } from "../db.ts";
import { checkProjectLaunchAdmission } from "../project-lifecycle.ts";
import {
  evaluateApplicablePolicies,
  normalizePolicyBody,
  policyCoversTarget,
  policyDigest,
  revisionExpands,
  type AutonomyAction,
  type AutonomyPolicyBody,
  type PolicyDecision,
  type PolicyTarget,
} from "../../shared/autonomy-policy.ts";
import { autonomyPolicyStore, policyTransaction, type ActivationRow, type PolicyRow } from "./policy-store.ts";

export class AutonomyPolicyError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
    this.name = "AutonomyPolicyError";
  }
}

let clock = () => Date.now();

export function setAutonomyClock(fn: () => number): void {
  clock = fn;
}

export function autonomyNow(): number {
  return clock();
}

function journal(eventType: "autonomy.policy.activated" | "autonomy.policy.paused" | "autonomy.policy.resumed" | "autonomy.policy.revoked" | "autonomy.action.authorized" | "autonomy.action.denied" | "autonomy.emergency.stopped", payload: Record<string, string | number>, idempotencyKey: string, projectPath?: string | null, taskId?: string | null): void {
  try {
    new ActivityJournalCore(db).record({
      eventType,
      projectPath: projectPath ?? null,
      actorType: eventType.startsWith("autonomy.action") ? "system" : "owner",
      actorId: eventType.startsWith("autonomy.action") ? "autonomy-policy" : "owner",
      targetType: eventType === "autonomy.emergency.stopped" ? "company" : "execution",
      targetId: String(payload.activationId ?? payload.policyId ?? "autonomy"),
      taskId: taskId ?? null,
      idempotencyKey,
      payload,
    });
  } catch (error) {
    if (eventType.startsWith("autonomy.policy.")) throw error;
    console.warn("[autonomy] activity journal skipped:", error instanceof Error ? error.message : error);
  }
}

function applicableFromActivation(activation: ActivationRow): { id: string; revision: number; digest: string; body: AutonomyPolicyBody } | null {
  const policy = autonomyPolicyStore.policyRevision(activation.policyId, activation.revision);
  if (!policy || policy.digest !== activation.digest) return null;
  return { id: policy.id, revision: policy.revision, digest: policy.digest, body: policy.body };
}

function livePoliciesFor(target: PolicyTarget): Array<{ id: string; revision: number; digest: string; body: AutonomyPolicyBody }> {
  const rows = [];
  for (const activation of autonomyPolicyStore.listActivations()) {
    const policy = applicableFromActivation(activation);
    if (!policy || !policy.body.projects.includes(target.projectPath)) continue;
    rows.push({ policy, activation });
  }
  const open = rows.filter((row) => row.activation.status === "active" || row.activation.status === "paused");
  const chosen = open.length > 0 ? open : rows.filter((row) => row.activation.status === "revoked" || row.activation.status === "expired");
  return chosen.map((row) => row.policy);
}

export function createAutonomyPolicy(raw: unknown): PolicyRow {
  const body = normalizePolicyBody(raw, autonomyNow());
  const id = randomUUID();
  return autonomyPolicyStore.insertPolicy({
    id,
    revision: 1,
    status: "draft",
    mode: body.mode,
    body,
    digest: policyDigest(body),
  });
}

export function reviseAutonomyPolicy(policyId: string, raw: unknown): { policy: PolicyRow; expandsExisting: string[] } {
  const current = autonomyPolicyStore.latestPolicy(policyId);
  if (!current) throw new AutonomyPolicyError("Policy not found.", 404);
  const incoming = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  const body = normalizePolicyBody({ ...incoming, expiresAt: typeof incoming.expiresAt === "number" ? incoming.expiresAt : current.body.expiresAt }, autonomyNow());
  const activation = autonomyPolicyStore.openForPolicy(policyId)[0];
  const expands = activation ? revisionExpands(autonomyPolicyStore.policyRevision(policyId, activation.revision)!.body, body) : [];
  const next = autonomyPolicyStore.insertPolicy({
    id: policyId,
    revision: current.revision + 1,
    status: "draft",
    mode: body.mode,
    body,
    digest: policyDigest(body),
  });
  return { policy: next, expandsExisting: expands };
}

export function activateAutonomyPolicy(policyId: string, revision?: number): ActivationRow {
  return policyTransaction(() => activateRevision(policyId, revision));
}

function activateRevision(policyId: string, revision?: number): ActivationRow {
  const policy = revision
    ? autonomyPolicyStore.policyRevision(policyId, revision)
    : autonomyPolicyStore.latestPolicy(policyId);
  if (!policy) throw new AutonomyPolicyError("Policy not found.", 404);
  if (policy.digest !== policyDigest(policy.body)) {
    throw new AutonomyPolicyError("Stored policy digest does not match its body.", 409);
  }
  if (autonomyPolicyStore.listActivations().some(row => row.policyId === policyId && row.revision > policy.revision)) {
    throw new AutonomyPolicyError("A newer policy revision has already been activated.", 409);
  }
  const existing = autonomyPolicyStore.activationForPolicy(policy.id, policy.revision);
  if (existing) {
    if (existing.digest !== policy.digest) throw new AutonomyPolicyError("Activation digest drifted from the policy revision.", 409);
    if (existing.status === "revoked" || existing.status === "expired") {
      throw new AutonomyPolicyError("A closed activation requires a new Owner revision.", 409);
    }
    return existing;
  }
  const now = autonomyNow();
  if (policy.body.expiresAt <= now) throw new AutonomyPolicyError("Policy is already expired.", 409);
  if (policy.body.spending.requireEnforceableCap) {
    throw new AutonomyPolicyError(
      "This policy requires a verified spending cap. Provider billing limits are not enforceable, so automatic execution cannot be activated.",
      409,
    );
  }
  for (const previous of autonomyPolicyStore.openForPolicy(policyId)) {
    const previousBody = applicableFromActivation(previous)?.body;
    if (!previousBody) throw new AutonomyPolicyError("Existing policy provenance no longer matches.", 409);
    const reasons = revisionExpands(previousBody, policy.body);
    if (reasons.length > 0) {
      throw new AutonomyPolicyError(
        `This revision expands the active authorization (${reasons.join(", ")}). Revoke it and activate the new revision explicitly.`,
        409,
      );
    }
    if (previous.status === "paused") {
      throw new AutonomyPolicyError("Resume or revoke the paused grant before activating its replacement.", 409);
    }
    retire(previous);
  }
  const id = randomUUID();
  const provenance = {
    actor: "owner",
    source: "owner-api",
    policyId: policy.id,
    revision: policy.revision,
    digest: policy.digest,
    activatedAt: now,
    mode: policy.body.mode,
  };
  const activation: ActivationRow = {
    id,
    policyId: policy.id,
    revision: policy.revision,
    digest: policy.digest,
    activatedBy: "owner",
    activatedAt: now,
    expiresAt: policy.body.expiresAt,
    status: "active",
    provenance,
  };
  autonomyPolicyStore.insertActivation(activation);
  autonomyPolicyStore.carryUsage(activation);
  autonomyPolicyStore.setPolicyStatus(policy.id, policy.revision, "active");
  journal(
    "autonomy.policy.activated",
    {
      policyId: policy.id,
      revision: policy.revision,
      activationId: id,
      mode: policy.body.mode,
      digest: policy.digest,
    },
    `autonomy-policy:${id}:activated`,
    policy.body.projects[0] ?? null,
  );
  return activation;
}

/** The append-only Activity row doubles as the durable command receipt.
 * A delayed retry cannot undo a later transition, including after restart. */
function transition(policyId: string, status: "active" | "paused", commandId: string): ActivationRow {
  if (typeof commandId !== "string" || !/^[a-z0-9_-]{1,100}$/i.test(commandId)) {
    throw new AutonomyPolicyError("Invalid policy command identifier.");
  }
  const event = status === "paused" ? "autonomy.policy.paused" : "autonomy.policy.resumed";
  const key = `autonomy-policy-command:${commandId}`;
  const result = policyTransaction(() => {
    const receipt = db.query<{ target_id: string; event_type: string }, [string]>(
      "SELECT target_id, event_type FROM activity_events WHERE idempotency_key = ?",
    ).get(key);
    if (receipt) {
      const current = autonomyPolicyStore.getActivation(receipt.target_id);
      if (receipt.event_type !== event || current?.policyId !== policyId) {
        throw new AutonomyPolicyError("This command belongs to a different policy action.", 409);
      }
      return current;
    }
    const activation = requireOpenActivation(policyId);
    if (status === "active") {
      if (activation.status === "revoked") throw new AutonomyPolicyError("A revoked policy cannot resume. Activate a new Owner revision.", 409);
      if (activation.status !== "paused") throw new AutonomyPolicyError("Only a paused policy can resume.", 409);
      if (autonomyPolicyStore.readEmergency().active) throw new AutonomyPolicyError("Emergency stop is active.", 409);
      if (autonomyNow() >= activation.expiresAt) {
        autonomyPolicyStore.setActivationStatus(activation.id, "expired");
        autonomyPolicyStore.setPolicyStatus(activation.policyId, activation.revision, "expired");
        autonomyPolicyStore.cancelUnclaimed(activation.id);
        return null;
      }
    } else if (activation.status !== "active") {
      throw new AutonomyPolicyError("Only an active policy can be paused.", 409);
    }
    const policy = applicableFromActivation(activation);
    if (!policy) throw new AutonomyPolicyError("Policy provenance no longer matches this activation.", 409);
    autonomyPolicyStore.setActivationStatus(activation.id, status);
    autonomyPolicyStore.setPolicyStatus(activation.policyId, activation.revision, status);
    journal(event, { policyId, revision: activation.revision, activationId: activation.id,
      mode: status === "paused" ? "paused" : policy.body.mode }, key);
    return { ...activation, status };
  });
  if (!result) throw new AutonomyPolicyError("The policy expired while paused.", 409);
  return result;
}

export function pauseAutonomyPolicy(policyId: string, commandId: string = randomUUID()): ActivationRow {
  return transition(policyId, "paused", commandId);
}

export function resumeAutonomyPolicy(policyId: string, commandId: string = randomUUID()): ActivationRow {
  return transition(policyId, "active", commandId);
}

export function revokeAutonomyPolicy(policyId: string): ActivationRow {
  return policyTransaction(() => {
    const latest = requireOpenActivation(policyId);
    // Even after the latest revision closed, older profiles may have orphaned grants.
    for (const row of autonomyPolicyStore.listActivations().filter(item => item.policyId === policyId)) {
      if (row.status === "active" || row.status === "paused") retire(row);
      else autonomyPolicyStore.cancelUnclaimed(row.id);
    }
    return autonomyPolicyStore.getActivation(latest.id)!;
  });
}

function retire(activation: ActivationRow): void {
  const { policyId } = activation;
  autonomyPolicyStore.setActivationStatus(activation.id, "revoked");
  autonomyPolicyStore.setPolicyStatus(activation.policyId, activation.revision, "revoked");
  autonomyPolicyStore.cancelUnclaimed(activation.id);
  journal("autonomy.policy.revoked", { policyId, revision: activation.revision, activationId: activation.id, mode: "revoked" }, `autonomy-policy:${activation.id}:revoked`);
}

function requireOpenActivation(policyId: string): ActivationRow {
  const policy = autonomyPolicyStore.latestPolicy(policyId);
  if (!policy) throw new AutonomyPolicyError("Policy not found.", 404);
  const activation = autonomyPolicyStore.openForPolicy(policyId)[0]
    ?? autonomyPolicyStore.listActivations().find((row) => row.policyId === policyId);
  if (!activation) throw new AutonomyPolicyError("Policy has no Owner activation.", 409);
  return activation;
}

export interface AuthorizeInput {
  target: PolicyTarget;
  missionId?: string | null;
  reworkUsed?: number;
  targetKey?: string;
  requiredActivationId?: string;
  /** Ignored as authority. Present so a router recommendation cannot be mistaken for a grant. */
  routerRecommended?: boolean;
}

export interface AuthorizeResult {
  decision: PolicyDecision;
  reservationId: string | null;
  replayed: boolean;
  launch: boolean;
}

function hasVerifiedQuota(target: PolicyTarget, now: number): boolean {
  if (!target.accountId || !target.provider || !target.model) return false;
  const core = new AccountCore(db, () => now);
  try {
    const account = core.getAccount(target.accountId);
    const harnessId = account.codexProfile?.harnessId ?? account.claudeProfile?.harnessId;
    const harness = harnessId ? harnesses.get(harnessId) : null;
    if (account.archivedAt !== null || !harness?.enabled ||
        ![harness.id, harness.kind, account.provider].includes(target.provider)) return false;
    return core.hasVerifiedHeadroom(account.id, harness.id, target.model);
  } catch {
    return false;
  }
}

export function authorizeAutonomyAction(input: AuthorizeInput): AuthorizeResult {
  // Serialize the last-slot read and the single logical reservation across SQLite connections.
  return policyTransaction(() => authorizeAndReserve(input));
}

/** A preview must enforce the same policy without occupying a worker or authorizing dispatch. */
export function inspectAutonomyAction(input: AuthorizeInput): PolicyDecision {
  return authorizeAndReserve(input, undefined, true).decision;
}

/** Validate the exact reservation after asynchronous preflight and again at submission.
 * A policy added since reservation cannot silently donate an unaccounted launch. */
export function validateReservedAction(input: AuthorizeInput, reservationId: string): boolean {
  return authorizeAndReserve(input, reservationId).decision.allow;
}

function authorizeAndReserve(input: AuthorizeInput, validating?: string, preview = false): AuthorizeResult {
  const now = autonomyNow();
  const emergency = autonomyPolicyStore.readEmergency();
  const projectPath = input.target.projectPath;
  const admission = projectPath ? checkProjectLaunchAdmission(projectPath) : { allowed: false, reason: "Target project is required." };
  const policies = livePoliciesFor(input.target).map((policy) => {
    const activation = autonomyPolicyStore.activationForPolicy(policy.id, policy.revision);
    return { policy, activation };
  }).filter((row) => row.activation && policyCoversTarget(row.policy.body, input.target));
  const activation = input.requiredActivationId
    ? policies.find(row => row.activation?.id === input.requiredActivationId)?.activation ?? null
    : policies.find(row => row.activation!.status === "active")?.activation ?? policies[0]?.activation ?? null;
  const consumes = input.target.action === "launch_task" || input.target.action === "run_qc" || input.target.action === "request_rework" || input.target.action === "complete_task";
  const targetKey = input.targetKey ?? `${input.target.action}:${input.target.taskId ?? projectPath}:0`;
  const existingReservation = !preview && activation && consumes ? autonomyPolicyStore.reservationByKey(activation.id, targetKey) : null;
  const usage = new Map(policies.map(row => {
    const current = row.activation!;
    return [row.policy.id, {
      ...autonomyPolicyStore.countLaunches(current.id, existingReservation?.id),
      activatedAt: current.activatedAt,
    }];
  }));
  const coveringPaused = policies.some((row) => row.activation?.status === "paused" && policyCoversTarget(row.policy.body, input.target));
  const decision = evaluateApplicablePolicies(
    policies.map((row) => row.policy),
    input.target,
    {
      usage,
      launchesUsed: 0,
      launchesInFlight: 0,
      reworkUsedForTask: input.reworkUsed ?? 0,
      now,
      activatedAt: activation?.activatedAt ?? now,
      lifecycleAllowed: admission.allowed,
      verifiedQuota: (input.target.action === "launch_task" || input.target.action === "run_qc") &&
        policies.some(row => row.policy.body.requireVerifiedQuota && policyCoversTarget(row.policy.body, input.target))
        ? hasVerifiedQuota(input.target, now) : undefined,
      lifecycleReason: admission.reason,
      emergencyStopped: emergency.active,
      paused: coveringPaused || activation?.status === "paused",
      revoked: activation?.status === "revoked",
      expired: activation ? now >= activation.expiresAt : false,
    },
  );
  if (input.requiredActivationId && activation?.status !== "active") {
    decision.allow = false;
    decision.reason = "The mission's exact Owner activation is no longer active.";
  }
  if (validating) {
    const covered = db.query<{ activation_id: string }, [string]>(
      "SELECT activation_id FROM autonomy_action_coverage WHERE reservation_id = ?",
    ).all(validating);
    decision.allow &&= existingReservation?.id === validating && existingReservation.missionId === input.missionId
      && (existingReservation.status === "reserved" || existingReservation.status === "consumed")
      && covered.length === policies.length
      && policies.every(({ activation }) => covered.some(row => row.activation_id === activation!.id));
    return { decision, reservationId: validating, replayed: true, launch: false };
  }
  if (input.routerRecommended && !decision.allow) {
    decision.reason = `${decision.reason} A router recommendation is not authority.`;
  }
  if (preview) return { decision, reservationId: null, replayed: false, launch: false };
  const deciding = policies.find(({ policy }) => policy.id === decision.policyId && policy.revision === decision.revision)?.activation;
  autonomyPolicyStore.recordDecision({
    activationId: deciding?.id ?? null,
    policyId: decision.policyId,
    revision: decision.revision,
    action: input.target.action,
    target: { ...input.target, routerRecommended: input.routerRecommended === true },
    verdict: decision.allow ? "allowed" : "denied",
    reason: decision.reason,
    missionId: input.missionId,
    taskId: input.target.taskId,
  });
  const eventBase = {
    policyId: decision.policyId ?? "none",
    revision: decision.revision ?? 0,
    activationId: deciding?.id ?? "none",
    action: input.target.action,
    missionId: input.missionId ?? "none",
  };
  if (existingReservation) {
    return { decision, reservationId: existingReservation.id, replayed: true, launch: false };
  }
  if (!decision.allow || !activation) {
    journal(
      "autonomy.action.denied",
      { ...eventBase, reasonCode: "denied" },
      `autonomy-deny:${activation?.id ?? "none"}:${input.target.action}:${input.target.taskId ?? projectPath}:${input.targetKey ?? "0"}`,
      projectPath,
      input.target.taskId,
    );
    return { decision, reservationId: null, replayed: false, launch: false };
  }
  if (!consumes) {
    journal("autonomy.action.authorized", eventBase, `autonomy-allow:${activation.id}:${input.target.action}:${input.target.taskId ?? projectPath}:${input.targetKey ?? "once"}`, projectPath, input.target.taskId);
    return { decision, reservationId: null, replayed: false, launch: true };
  }
  const reserved = autonomyPolicyStore.insertReservation({
    activationId: activation.id,
    policyId: activation.policyId,
    revision: activation.revision,
    action: input.target.action,
    targetKey,
    missionId: input.missionId ?? null,
    taskId: input.target.taskId ?? null,
    projectPath,
    status: "reserved",
  }, policies.map(row => row.activation!.id));
  journal(
    "autonomy.action.authorized",
    eventBase,
    `autonomy-allow:${activation.id}:${targetKey}`,
    projectPath,
    input.target.taskId,
  );
  return { decision, reservationId: reserved.id, replayed: false, launch: true };
}

export function consumeAutonomyReservation(id: string): void {
  autonomyPolicyStore.setReservationStatus(id, "consumed");
}

export function releaseAutonomyReservation(id: string): void {
  autonomyPolicyStore.setReservationStatus(id, "released");
}

export function cancelAutonomyReservation(id: string): void {
  autonomyPolicyStore.setReservationStatus(id, "cancelled");
}

export function autonomyStatus() {
  const emergency = autonomyPolicyStore.readEmergency();
  const policies = autonomyPolicyStore.listPolicies();
  const activations = autonomyPolicyStore.listActivations();
  const activeFull = activations.some((row) => row.status === "active" && autonomyPolicyStore.policyRevision(row.policyId, row.revision)?.body.mode === "full-autonomy" && autonomyNow() < row.expiresAt && !emergency.active);
  const activeAutonomous = activations.some((row) => row.status === "active" && autonomyPolicyStore.policyRevision(row.policyId, row.revision)?.body.mode === "autonomous" && autonomyNow() < row.expiresAt && !emergency.active);
  return {
    emergency,
    policies,
    activations,
    bindings: autonomyPolicyStore.listBindings(),
    decisions: autonomyPolicyStore.listDecisions(40),
    journal: autonomyPolicyStore.listJournal(20),
    enforcement: {
      supervised: !activeFull && !activeAutonomous,
      autonomousActive: activeAutonomous,
      fullAutonomyActive: activeFull,
    },
  };
}

export function expireDuePolicies(): number {
  const now = autonomyNow();
  let changed = 0;
  for (const activation of autonomyPolicyStore.listActivations()) {
    if ((activation.status === "active" || activation.status === "paused") && now >= activation.expiresAt) {
      autonomyPolicyStore.setActivationStatus(activation.id, "expired");
      autonomyPolicyStore.setPolicyStatus(activation.policyId, activation.revision, "expired");
      autonomyPolicyStore.cancelUnclaimed(activation.id);
      changed += 1;
    }
  }
  return changed;
}

export type { AutonomyAction };
