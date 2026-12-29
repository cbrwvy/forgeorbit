/**
 * Owner-facing readiness. executableNow is false until a future authorized
 * live run. A catalog, a binary, or a CLI login is not that run.
 */
import { PROVIDER_RUNTIME_CONTRACTS, PROVIDER_RUNTIME_IDS, type ProviderRuntimeId } from "./contract.ts";

export type ReadinessFlag = "yes" | "no" | "unknown";
type ManagedRole = "needs-authorization" | "fixture-only" | "blocked" | "missing-cli";

export interface RuntimeReadiness {
  providerId: ProviderRuntimeId;
  label: string;
  installed: ReadinessFlag;
  cliVersion: string | null;
  adapterVersion: string;
  authentication: "unknown" | "cli-reported" | "local-evidence" | "absent";
  accountBinding: "exact-profile" | "partial" | "ambient-blocked" | "none" | "gateway" | "unknown";
  identity: "unknown";
  models: "unknown" | "catalog-only";
  developer: ManagedRole;
  reviewer: ManagedRole;
  sandbox: "outer-seatbelt" | "incompatible" | "not-verified" | "provider-policy";
  blockerCodes: string[];
  quotaSource: "unknown" | "recorded-percent" | "run-telemetry";
  authorizedExecution: "not-authorized";
  genuineExecution: "not-verified";
  executableNow: false;
  /** What the harness's launch resolves to, from the same resolver the launch uses (Direction 9). Null for a provider with no harness here. */
  launchTarget: import("../provider-launch-target.ts").LaunchTargetFacts | null;
}

const LABELS: Record<ProviderRuntimeId, string> = {
  codex: "Codex",
  "claude-code": "Claude Code",
  cursor: "Cursor",
  antigravity: "Antigravity",
  gemini: "Gemini CLI",
  fx: "fx",
  "deepseek-dsh": "DeepSeek DSH",
};

interface ReadinessProbe {
  installed: boolean | null;
  enabled?: boolean;
  available?: boolean;
  cliVersion?: string | null;
  authentication?: RuntimeReadiness["authentication"];
  launchTarget?: RuntimeReadiness["launchTarget"];
}

export function readinessFor(input: ReadinessProbe & { providerId: ProviderRuntimeId }): RuntimeReadiness {
  const contract = PROVIDER_RUNTIME_CONTRACTS[input.providerId];
  const installed: ReadinessFlag = input.installed == null ? "unknown" : input.installed ? "yes" : "no";
  // Manual project adapters may exist without a managed production launcher.
  const supervised = input.providerId === "codex" || input.providerId === "claude-code";
  const fixtureOnly = input.providerId === "antigravity" || input.providerId === "gemini" || input.providerId === "fx";
  const missing = installed === "no";
  let eligibility: ManagedRole = "blocked";
  if ((supervised || fixtureOnly) && missing) eligibility = "missing-cli";
  else if (fixtureOnly) eligibility = "fixture-only";
  else if (supervised && installed === "yes" && input.enabled !== false && input.available !== false
    && input.authentication !== "absent" && input.launchTarget?.verdict !== "blocked") {
    eligibility = "needs-authorization";
  }
  const blockerCodes = ["live-not-authorized", "identity-unknown"];
  if (supervised) blockerCodes.push("owner-proof-required");
  if (fixtureOnly) blockerCodes.push("fixture-only");
  if (input.enabled === false) blockerCodes.push("disabled");
  if (installed === "yes" && input.available === false && input.enabled !== false) blockerCodes.push("unavailable");
  if (input.providerId === "cursor") blockerCodes.push("cursor-sandbox");
  if (input.providerId === "deepseek-dsh") blockerCodes.push("deepseek-containment");
  if (input.providerId === "claude-code") blockerCodes.push("claude-partial-isolation");
  if (input.providerId === "fx") blockerCodes.push("fx-gateway");
  if (missing) blockerCodes.push("missing-cli");
  if (contract.quotaDataVerified === false) blockerCodes.push("quota-unknown");
  return {
    providerId: input.providerId,
    label: LABELS[input.providerId],
    installed,
    cliVersion: input.cliVersion ?? null,
    adapterVersion: contract.adapterVersion,
    authentication: input.authentication ?? "unknown",
    accountBinding: contract.capabilities.accountBinding.state === "unknown" ? "unknown"
      : contract.isolation === "exact-profile" ? "exact-profile"
      : contract.isolation === "partial-serialize" ? "partial"
        : contract.isolation === "ambient-blocked" ? "ambient-blocked"
          : contract.isolation === "gateway-not-upstream" ? "gateway"
            : "none",
    identity: "unknown",
    models: "unknown",
    developer: eligibility,
    reviewer: eligibility,
    sandbox: input.providerId === "cursor" ? "incompatible"
      : input.providerId === "deepseek-dsh" || fixtureOnly ? "not-verified"
        : input.providerId === "codex" ? "outer-seatbelt"
          : "provider-policy",
    blockerCodes,
    quotaSource: input.providerId === "codex" ? "recorded-percent" : input.providerId === "claude-code" ? "run-telemetry" : "unknown",
    authorizedExecution: "not-authorized",
    genuineExecution: "not-verified",
    executableNow: false,
    launchTarget: input.launchTarget ?? null,
  };
}

export function readinessMatrix(probes: Partial<Record<ProviderRuntimeId, ReadinessProbe>>): RuntimeReadiness[] {
  return PROVIDER_RUNTIME_IDS.map((providerId) => readinessFor({ ...(probes[providerId] ?? { installed: null }), providerId }));
}
