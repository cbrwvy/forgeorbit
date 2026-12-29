/**
 * Recorded protocol parsers. They do not open a socket, spawn a CLI, or
 * redeem credits. A fixture account is a synthetic registration.
 */
import { DEEPSEEK_SURFACES } from "./contract.ts";
import { classifyProviderError, type ProviderErrorClass } from "./receipts.ts";

export interface ParsedTransport {
  providerId: string;
  sessionId: string | null;
  turnId: string | null;
  modelId: string | null;
  ok: boolean;
  errorClass: ProviderErrorClass | null;
  message: string | null;
  turnUsage: unknown;
  cumulativeUsage: unknown;
  rateLimits: unknown;
  gatewayAccount: string | null;
  upstreamAccount: string | null;
  tools: string[];
  redeemedCredits: false;
  processStarted: false;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function linesOf(fixture: string) {
  return fixture.split("\n").map((line) => line.trim()).filter(Boolean).map((line) => {
    try { return asRecord(JSON.parse(line)); } catch { return null; }
  });
}

function emptyTransport(providerId: string): ParsedTransport {
  return {
    providerId, sessionId: null, turnId: null, modelId: null, ok: false, errorClass: null, message: null,
    turnUsage: null, cumulativeUsage: null, rateLimits: null, gatewayAccount: null, upstreamAccount: null, tools: [],
    redeemedCredits: false, processStarted: false,
  };
}

function fail(parsed: ParsedTransport, errorClass: ProviderErrorClass, message: string): ParsedTransport {
  // A later success or truncated record must not erase a provider failure.
  if (!parsed.errorClass || parsed.errorClass === "unknown") {
    parsed.errorClass = errorClass;
    parsed.message = message;
  }
  return parsed;
}

function providerFailure(parsed: ParsedTransport, error: unknown, status?: unknown) {
  const detail = asRecord(error);
  const code = [detail?.type, detail?.code, status].filter((value) => typeof value === "string" || typeof value === "number").join(" ");
  const message = typeof error === "string" ? error : typeof detail?.message === "string" ? detail.message : "Provider turn failed.";
  return fail(parsed, classifyProviderError({
    code, message,
    cancelled: /cancelled|canceled|interrupted|aborted_(streaming|tools)|AbortError/i.test(code),
    timedOut: /timeout|timed_out|ETIMEDOUT/i.test(code),
  }), message);
}

function bind(parsed: ParsedTransport, field: "modelId" | "sessionId" | "turnId" | "gatewayAccount" | "upstreamAccount", value: unknown) {
  if (value == null) return;
  if (typeof value !== "string" || !value.trim() || (parsed[field] != null && parsed[field] !== value)) {
    fail(parsed, field === "modelId" ? "unsupported-model" : "unknown", `Invalid or conflicting ${field} in recorded turn.`);
    return;
  }
  parsed[field] = value;
}

function finish(parsed: ParsedTransport, completed: boolean, expectedModel?: string) {
  if (parsed.errorClass) return parsed;
  if (!completed) return fail(parsed, "unknown", "The recording has no complete successful turn.");
  if (expectedModel != null && parsed.modelId !== expectedModel) {
    return fail(parsed, parsed.modelId ? "unsupported-model" : "unknown", "The recording does not confirm the requested model.");
  }
  parsed.ok = true;
  return parsed;
}

export function parseCodexFixture(fixture: string, expectedModel?: string): ParsedTransport {
  const parsed = emptyTransport("codex");
  let completed = false;
  for (const message of linesOf(fixture)) {
    if (!message) return fail(parsed, "unknown", "Malformed Codex record.");
    if (message.method === "account/rateLimits/redeem" || message.method === "credits/redeem") {
      return fail(parsed, "permission-denied", "Earned reset credits are not redeemed.");
    }
    const method = message.method ?? message.type;
    const params = asRecord(message.params) ?? asRecord(message.result) ?? {};
    if (message.error != null || method === "error" || method === "turn.failed" || method === "turn/failed") {
      return providerFailure(parsed, message.error ?? params.error ?? message.message);
    }
    if (method === "account/rateLimits/read" || params.rateLimits || params.rateLimitsByLimitId) {
      parsed.rateLimits = params.rateLimitsByLimitId ?? params.rateLimits ?? message.result;
    }
    if (method === "turn/interrupt") return fail(parsed, "cancelled", "Codex turn interrupted.");
    if (method === "account/rateLimits/read" || method === "account/rateLimits/updated") continue;
    if (completed) return fail(parsed, "unknown", "Unexpected event after Codex completion.");
    bind(parsed, "sessionId", params.threadId ?? asRecord(params.thread)?.id ?? message.thread_id);
    // A client request names the desired model. Only a provider event can
    // confirm which model ran the turn for the recorded receipt.
    const report = method === "turn/started" || method === "turn/completed" ||
      method === "turn.started" || method === "turn.completed";
    if (report) bind(parsed, "modelId", params.model ?? message.model);
    const turn = asRecord(params.turn);
    if (method === "turn/start" || method === "turn/started" || method === "turn/completed" || turn) {
      bind(parsed, "turnId", params.turnId);
      bind(parsed, "turnId", turn?.id);
      if (report) bind(parsed, "modelId", turn?.model);
      if (turn?.error != null || params.error != null) return providerFailure(parsed, turn?.error ?? params.error);
    }
    if (method === "turn/completed") {
      // App-server sends a nested turn. Older normalized fixtures use a flat turnId.
      const status = turn ? turn.status : params.status;
      if (status !== "completed" && (turn || status !== undefined)) return providerFailure(parsed, null, status);
      if (!(turn ? turn.id : params.turnId)) return fail(parsed, "unknown", "Missing Codex completion id.");
      completed = true;
      parsed.turnUsage = turn?.usage ?? params.usage ?? null;
      parsed.cumulativeUsage = params.cumulativeUsage ?? null;
    } else if (method === "turn.completed") {
      // codex exec --json has no turn id. Usage on its own is never terminal.
      if (message.status != null && message.status !== "completed") return providerFailure(parsed, message.message, message.status);
      completed = true;
      parsed.turnUsage = message.usage ?? null;
    }
  }
  return finish(parsed, completed, expectedModel);
}

/** usedPercent is not a remaining-request count. */
export function interpretCodexRateLimit(bucket: unknown): { limitId: string | null; usedPercent: number | null; windowMins: number | null; resetsAt: number | null; remainingRequests: null } {
  const row = asRecord(bucket);
  const primary = asRecord(row?.primary);
  const percent = primary && typeof primary.usedPercent === "number" ? primary.usedPercent : null;
  return {
    limitId: typeof row?.limitId === "string" ? row.limitId : null,
    usedPercent: percent,
    windowMins: primary && typeof primary.windowDurationMins === "number" ? primary.windowDurationMins : null,
    resetsAt: primary && typeof primary.resetsAt === "number" ? primary.resetsAt : null,
    remainingRequests: null,
  };
}

export function parseClaudeFixture(fixture: string, expectedModel: string, readOnly: boolean): ParsedTransport {
  const parsed = emptyTransport("claude-code");
  const allowed = new Set(readOnly ? ["Read", "Glob", "Grep"] : ["Read", "Glob", "Grep", "Edit", "Write"]);
  let initialized = false;
  let completed = false;
  for (const event of linesOf(fixture)) {
    if (!event) return fail(parsed, "unknown", "Malformed Claude record.");
    if (event.type === "error" || event.error != null) return providerFailure(parsed, event.error ?? event.message);
    if (completed) return fail(parsed, "unknown", "Unexpected event after Claude result.");
    bind(parsed, "sessionId", event.session_id);
    if (event.type === "system" && event.subtype === "init") {
      if (initialized) return fail(parsed, "unknown", "Duplicate Claude session initialization.");
      initialized = true;
      bind(parsed, "modelId", event.model);
      if (Array.isArray(event.tools)) parsed.tools = event.tools.filter((tool): tool is string => typeof tool === "string");
    }
    if (event.type === "assistant") {
      const message = asRecord(event.message);
      bind(parsed, "modelId", message?.model);
      const content = Array.isArray(message?.content) ? message.content : [];
      for (const block of content) {
        const item = asRecord(block);
        if (item?.type === "tool_use" && typeof item.name === "string") parsed.tools.push(item.name);
      }
    }
    if (event.type === "result") {
      if (event.subtype !== "success" || event.is_error !== false || event.api_error_status != null ||
        (event.terminal_reason != null && event.terminal_reason !== "completed") || event.num_turns === 0 || event.local_command != null) {
        const detail = Array.isArray(event.errors) ? event.errors[0] : event.result;
        return providerFailure(parsed, detail, event.terminal_reason ?? event.api_error_status ?? event.subtype);
      }
      if (!initialized || typeof event.session_id !== "string" || typeof event.result !== "string") {
        return fail(parsed, "unknown", "Incomplete Claude result.");
      }
      completed = true;
      bind(parsed, "turnId", event.uuid);
      parsed.turnUsage = event.usage ?? null;
    }
  }
  if (parsed.tools.some((tool) => !allowed.has(tool))) {
    return fail(parsed, "permission-denied", "Claude fixture requested a tool outside the allowed set.");
  }
  return finish(parsed, completed, expectedModel);
}

export function parseCursorFixture(fixture: string): ParsedTransport {
  const text = fixture.toLowerCase();
  const sandbox = /sandbox mode is enabled but not available|sandbox_apply|operation not permitted/.test(text);
  return {
    providerId: "cursor", sessionId: null, turnId: null, modelId: null, ok: false,
    errorClass: sandbox ? "containment" : "unknown",
    message: sandbox ? "Cursor sandbox startup failed. No model request was sent." : "Cursor fixture did not establish a compatible startup.",
    turnUsage: null, cumulativeUsage: null, rateLimits: null, gatewayAccount: null, upstreamAccount: null, tools: [],
    redeemedCredits: false, processStarted: false,
  };
}

export function parseDeepSeekFixture(fixture: string): ParsedTransport & { apiBalanceIdentifiesHarness: false } {
  const row = asRecord(linesOf(fixture)[0]);
  const isApiBalance = row?.object === "balance" || typeof row?.is_available === "boolean";
  return {
    providerId: isApiBalance ? "deepseek-api" : "deepseek-dsh",
    sessionId: null, turnId: null, modelId: null, ok: false, errorClass: "containment",
    message: isApiBalance ? DEEPSEEK_SURFACES.api.note : DEEPSEEK_SURFACES.harness.note,
    turnUsage: null, cumulativeUsage: null, rateLimits: null, gatewayAccount: null, upstreamAccount: null, tools: [],
    redeemedCredits: false, processStarted: false, apiBalanceIdentifiesHarness: false,
  };
}

const readTools = new Set(["read", "search", "glob", "grep", "read_file", "read_many_files", "list_directory", "search_file_content", "view_file", "list_dir"]);

function recordTools(parsed: ParsedTransport, tools: unknown, readOnly: boolean) {
  if (tools == null) return;
  if (!Array.isArray(tools)) return fail(parsed, "unknown", "Malformed tool list.");
  for (const name of tools) {
    if (typeof name !== "string" || !name) return fail(parsed, "unknown", "Missing tool identity.");
    parsed.tools.push(name);
    if (readOnly && !readTools.has(name.toLowerCase())) {
      return fail(parsed, "permission-denied", "Reviewer fixture requested a tool outside the read-only set.");
    }
  }
}

function acpModel(parsed: ParsedTransport, params: Record<string, unknown>) {
  bind(parsed, "modelId", params.model);
  bind(parsed, "modelId", asRecord(params.models)?.currentModelId);
  if (Array.isArray(params.configOptions)) {
    for (const option of params.configOptions) {
      const entry = asRecord(option);
      if (entry?.category === "model" || entry?.id === "model") bind(parsed, "modelId", entry.currentValue);
    }
  }
}

export function parseAcpFixture(providerId: "antigravity" | "fx", fixture: string, expectedModel: string, readOnly: boolean): ParsedTransport {
  const parsed = emptyTransport(providerId);
  let setupId: string | number | null = null;
  let promptId: string | number | null = null;
  let completed = false;
  for (const message of linesOf(fixture)) {
    if (!message) return fail(parsed, "unknown", "Malformed ACP record.");
    if (message.error != null) return providerFailure(parsed, message.error);
    const method = message.method;
    const result = asRecord(message.result);
    const params = asRecord(message.params) ?? result ?? {};
    const id = typeof message.id === "string" || typeof message.id === "number" ? message.id : null;
    if (method === "session/cancel") return fail(parsed, "cancelled", "ACP turn cancelled.");
    if (completed) return fail(parsed, "unknown", "Unexpected event after ACP completion.");

    // Normalized recordings include the session id directly on session/new.
    // Wire recordings instead pair that request with its JSON-RPC response.
    if (method === "session/new") {
      if (parsed.sessionId || setupId != null) return fail(parsed, "unknown", "Duplicate ACP session.");
      if (params.sessionId == null) {
        if (id == null) return fail(parsed, "unknown", "Missing ACP session request id.");
        setupId = id;
        continue;
      }
      bind(parsed, "sessionId", params.sessionId);
    } else if (setupId != null && id === setupId && !method && result) {
      bind(parsed, "sessionId", result.sessionId);
      setupId = null;
    } else if (method === "session/prompt") {
      if (id == null || promptId != null || !parsed.sessionId || params.sessionId !== parsed.sessionId) {
        return fail(parsed, "unknown", "Unbound or duplicate ACP prompt.");
      }
      promptId = id;
    } else if (method === "session/update" || method === "session/request_permission") {
      if (!parsed.sessionId || params.sessionId !== parsed.sessionId) return fail(parsed, "unknown", "ACP update for another session.");
      const update = asRecord(params.update);
      if (update) acpModel(parsed, update);
      const tool = method === "session/request_permission" ? asRecord(params.toolCall) : update;
      if (method === "session/request_permission" || update?.sessionUpdate === "tool_call" ||
        (update?.sessionUpdate === "tool_call_update" && update.kind != null)) {
        recordTools(parsed, [tool?.kind ?? tool?.name], readOnly);
      }
    } else if (result && !method && (result.stopReason != null || (promptId != null && id === promptId))) {
      if (promptId == null || id !== promptId) return fail(parsed, "unknown", "Unexpected ACP prompt response.");
      if (result.error != null) return providerFailure(parsed, result.error);
      if (result.stopReason !== "end_turn") {
        return fail(parsed, result.stopReason === "cancelled" ? "cancelled" : "unknown", "ACP prompt ended without end_turn.");
      }
      completed = true;
      // session/update context usage is cumulative. Only the prompt result belongs to this turn.
      parsed.turnUsage = result.usage ?? null;
    } else {
      continue;
    }
    bind(parsed, "sessionId", params.sessionId);
    bind(parsed, "gatewayAccount", params.gatewayAccount);
    bind(parsed, "upstreamAccount", params.upstreamAccount);
    acpModel(parsed, params);
    recordTools(parsed, params.tools, readOnly);
  }
  finish(parsed, completed, expectedModel);
  if (parsed.ok && providerId === "fx" && parsed.upstreamAccount == null) {
    parsed.message = "The upstream provider account is unknown.";
  }
  return parsed;
}

export function parseGeminiFixture(fixture: string, expectedModel: string, readOnly: boolean): ParsedTransport {
  const parsed = emptyTransport("gemini");
  // --output-format json writes one pretty-printed object. stream-json writes JSONL.
  let events: ReturnType<typeof linesOf>;
  try { events = [asRecord(JSON.parse(fixture))]; } catch { events = linesOf(fixture); }
  let initialized = false;
  let completed = false;
  for (const event of events) {
    if (!event) return fail(parsed, "unknown", "Malformed Gemini record.");
    if (event.type === "error" && event.severity === "warning") continue;
    if (event.error != null || event.type === "error") {
      return providerFailure(parsed, event.error ?? event.message, event.status);
    }
    if (completed) return fail(parsed, "unknown", "Unexpected event after Gemini result.");
    bind(parsed, "sessionId", event.session_id);
    bind(parsed, "sessionId", event.sessionId);
    bind(parsed, "turnId", event.turnId);
    bind(parsed, "modelId", event.model);
    recordTools(parsed, event.tools, readOnly);
    if (event.type === "init") {
      if (initialized) return fail(parsed, "unknown", "Duplicate Gemini session initialization.");
      initialized = true;
      continue;
    }
    if (event.type === "tool_use") recordTools(parsed, [event.tool_name], readOnly);
    if (event.type === "result") {
      if (event.status !== "success") return providerFailure(parsed, event.message, event.status);
      if (!initialized) return fail(parsed, "unknown", "Gemini result without session initialization.");
      completed = true;
    } else if (event.type == null && events.length === 1) {
      if (event.status != null && event.status !== "success") return providerFailure(parsed, event.message, event.status);
      completed = typeof event.response === "string" && event.response.trim().length > 0;
    } else {
      continue;
    }
    const stats = asRecord(event.stats);
    const models = asRecord(stats?.models);
    if (models) {
      const ids = Object.keys(models);
      if (ids.length !== 1 || ids[0] !== expectedModel) {
        return fail(parsed, "unsupported-model", "Gemini usage does not identify one matching model.");
      }
      bind(parsed, "modelId", ids[0]);
    }
    const tools = asRecord(asRecord(stats?.tools)?.byName);
    if (tools) recordTools(parsed, Object.keys(tools), readOnly);
    const tokens = asRecord(asRecord(models?.[expectedModel])?.tokens);
    if (tokens) {
      parsed.turnUsage = { inputTokens: tokens.prompt, outputTokens: tokens.candidates, cacheReadTokens: tokens.cached };
    } else if (stats?.input_tokens != null) {
      // stream-json also reports uncached input separately. Use the full prompt count.
      parsed.turnUsage = { input_tokens: stats.input_tokens, output_tokens: stats.output_tokens, cached_input_tokens: stats.cached };
    } else {
      parsed.turnUsage = stats;
    }
  }
  return finish(parsed, completed, expectedModel);
}
