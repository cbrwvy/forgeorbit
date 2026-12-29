import { expect, test } from "bun:test";
import { PROVIDER_RUNTIME_IDS, providerRuntimeContract } from "./contract.ts";
import { interpretCodexRateLimit, parseAcpFixture, parseClaudeFixture, parseCodexFixture, parseGeminiFixture } from "./transports.ts";
import { planProviderExecution } from "./negotiate.ts";
import { readinessMatrix } from "./readiness.ts";
import { runProviderRuntimeScenario } from "./scenario.ts";

function transcript(...events: object[]): string {
  return events.map((event) => JSON.stringify(event)).join("\n");
}

test("Codex refuses incomplete terminals followed by success and conflicting exec status", () => {
  const end = { method: "turn/completed", params: { turnId: "t", model: "m" } };
  expect(parseCodexFixture(transcript({ method: "turn/completed", params: {} }, end)).ok).toBe(false);
  expect(parseCodexFixture(transcript({ type: "turn.completed", status: "failed" })).ok).toBe(false);
  const cli = transcript({ type: "thread.started", thread_id: "s" }, { type: "turn.started" },
    { type: "turn.completed", usage: { input_tokens: 4 } });
  expect(parseCodexFixture(cli)).toMatchObject({ ok: true, sessionId: "s", modelId: null, turnUsage: { input_tokens: 4 } });
  expect(parseCodexFixture(cli, "m").ok).toBe(false);
});

test("Claude and Gemini do not recover an invalid terminal by accepting another one", () => {
  const init = { type: "system", subtype: "init", session_id: "s", model: "m" };
  const result = { type: "result", subtype: "success", session_id: "s", is_error: false, result: "answer" };
  expect(parseClaudeFixture(transcript(init, { ...result, result: null }, result), "m", true).ok).toBe(false);
  const success = { type: "result", status: "success" };
  expect(parseGeminiFixture(transcript(success, { type: "init", model: "m" }, success), "m", true).ok).toBe(false);
});

test("Codex needs one completed turn, including the final status for app-server turns", () => {
  const start = { method: "turn/start", params: { turnId: "t", model: "m", usage: { input_tokens: 4 } } };
  const end = (status: string, id = "t") => ({ method: "turn/completed", params: { turn: { id, status } } });
  expect(parseCodexFixture(transcript(start)).ok).toBe(false);
  expect(parseCodexFixture(transcript(start, end("completed"))).ok).toBe(true);
  expect(parseCodexFixture(transcript(start, end("interrupted"))).errorClass).toBe("cancelled");
  expect(parseCodexFixture(transcript(start, end("failed"))).ok).toBe(false);
  expect(parseCodexFixture(transcript(start, end("completed", "other"))).ok).toBe(false);
  expect(parseCodexFixture(transcript(start, end("completed"), end("completed"))).ok).toBe(false);
  expect(parseCodexFixture(transcript({ method: "turn/completed", params: {
    turn: { id: "t", status: "failed", error: { message: "rate limit" } },
  } })).errorClass).toBe("rate-limit");
});

test("Claude requires a successful result for the same session and model", () => {
  const init = { type: "system", subtype: "init", session_id: "s", model: "m" };
  const result = { type: "result", subtype: "success", session_id: "s", is_error: false, result: "answer" };
  const parse = (...events: object[]) => parseClaudeFixture(transcript(init, ...events), "m", true);
  expect(parse().ok).toBe(false);
  expect(parse({ type: "assistant", message: { model: "m", usage: { input_tokens: 1 } } }).ok).toBe(false);
  expect(parse(result).ok).toBe(true);
  expect(parse({ ...result, subtype: "error_max_turns" }).ok).toBe(false);
  expect(parse({ ...result, is_error: true, result: "authentication failed" }).errorClass).toBe("authentication");
  expect(parse({ ...result, terminal_reason: "aborted_streaming" }).errorClass).toBe("cancelled");
  expect(parse({ ...result, session_id: "other" }).ok).toBe(false);
  expect(parse({ type: "assistant", message: { model: "other" } }, result).errorClass).toBe("unsupported-model");
  expect(parse(result, result).ok).toBe(false);
  expect(parseClaudeFixture(transcript(init, result) + "\n{", "m", true).ok).toBe(false);
});

for (const provider of ["antigravity", "fx"] as const) {
  test(`${provider} needs one matching ACP prompt response and retains cancellation or failure`, () => {
    const session = { method: "session/new", params: { sessionId: "s", model: "m", gatewayAccount: "gateway" } };
    const prompt = { id: 2, method: "session/prompt", params: { sessionId: "s", prompt: [] } };
    const end = { id: 2, result: { stopReason: "end_turn", usage: { inputTokens: 2 } } };
    const parse = (...events: object[]) => parseAcpFixture(provider, transcript(session, ...events), "m", true);
    expect(parse().ok).toBe(false);
    expect(parse(prompt).ok).toBe(false);
    expect(parse(end).ok).toBe(false);
    expect(parse(prompt, { ...end, id: 3 }).ok).toBe(false);
    expect(parse(prompt, end, end).ok).toBe(false);
    expect(parse(prompt, { id: 2, result: { stopReason: "refused" } }).ok).toBe(false);
    expect(parse(prompt, { id: 2, result: { stopReason: "cancelled" } }).errorClass).toBe("cancelled");
    expect(parse(prompt, { method: "session/cancel", params: { sessionId: "s" } }, end).errorClass).toBe("cancelled");
    expect(parse(prompt, { id: 2, error: { message: "quota exhausted" } }, end).errorClass).toBe("quota");
    expect(parse(prompt, { method: "session/update", params: { sessionId: "other" } }, end).ok).toBe(false);
    expect(parse(prompt, { method: "session/update", params: {
      sessionId: "s", update: { sessionUpdate: "tool_call", kind: "execute" },
    } }, end).errorClass).toBe("permission-denied");
    expect(parse(prompt, end)).toMatchObject({
      ok: true, processStarted: false, gatewayAccount: "gateway", upstreamAccount: null, turnUsage: { inputTokens: 2 },
    });
  });
}

test("ACP session setup reads the selected model and never attributes context usage to the turn", () => {
  const parse = (model: string) => parseAcpFixture("antigravity", transcript(
    { id: 1, method: "session/new", params: { cwd: "/tmp/project", mcpServers: [] } },
    { id: 1, result: { sessionId: "s", configOptions: [{ category: "model", currentValue: model }] } },
    { id: 2, method: "session/prompt", params: { sessionId: "s", prompt: [] } },
    { method: "session/update", params: { sessionId: "s", update: { sessionUpdate: "usage_update", used: 50 } } },
    { id: 2, result: { stopReason: "end_turn" } },
  ), "m", true);
  expect(parse("m")).toMatchObject({ ok: true, sessionId: "s", turnUsage: null });
  expect(parse("other").errorClass).toBe("unsupported-model");
});

test("Gemini headless JSON requires an answer and a single matching model", () => {
  const stats = { models: { m: { tokens: { prompt: 8, candidates: 2, cached: 3 } } } };
  const parse = (event: object) => parseGeminiFixture(JSON.stringify(event, null, 2), "m", true);
  expect(parseGeminiFixture(transcript({ model: "m", stats }), "m", true).ok).toBe(false);
  expect(parse({ session_id: "s", response: "answer", stats })).toMatchObject({
    ok: true, sessionId: "s", modelId: "m", turnUsage: { inputTokens: 8, outputTokens: 2, cacheReadTokens: 3 },
  });
  expect(parse({ response: "answer", stats: { models: { m: {}, other: {} } } }).ok).toBe(false);
  expect(parse({ model: "m", response: "answer", stats: { models: { other: {} } } }).errorClass).toBe("unsupported-model");
  expect(parse({ model: "m", response: "answer", stats: { tools: { byName: { write_file: {} } } } }).errorClass).toBe("permission-denied");
  expect(parse({ model: "m", error: { type: "TimeoutError", message: "expired" } }).errorClass).toBe("timeout");
});

test("Gemini stream checks the whole transcript, including late failures and tool use", () => {
  const init = { type: "init", session_id: "s", model: "m" };
  const result = { type: "result", status: "success", stats: { input_tokens: 5, output_tokens: 2 } };
  const parse = (...events: object[]) => parseGeminiFixture(transcript(init, ...events), "m", true);
  expect(parse().ok).toBe(false);
  expect(parse(result)).toMatchObject({ ok: true, sessionId: "s", turnUsage: { input_tokens: 5 } });
  expect(parse({ ...result, status: "error", error: { message: "usage limit reached" } }).errorClass).toBe("rate-limit");
  expect(parse({ ...result, status: "cancelled" }).errorClass).toBe("cancelled");
  expect(parse({ type: "error", severity: "error", message: "authentication failed" }, result).errorClass).toBe("authentication");
  expect(parse({ type: "error", severity: "warning", error: { message: "diagnostics withheld" } }, result).ok).toBe(true);
  expect(parse({ type: "tool_use", tool_name: "run_shell_command" }, result).errorClass).toBe("permission-denied");
  expect(parse(result, result).ok).toBe(false);
  expect(parse(result, { type: "message", role: "assistant", content: "late" }).ok).toBe(false);
});

test("every supported harness has an explicit contract and is not marked genuinely executed", () => {
  expect(PROVIDER_RUNTIME_IDS).toHaveLength(7);
  for (const id of PROVIDER_RUNTIME_IDS) {
    const contract = providerRuntimeContract(id);
    expect(contract?.adapterImplemented).toBe(true);
    expect(contract?.genuineExecutionVerified).toBe(false);
    expect(contract?.accountIdentityVerified).toBe(false);
    expect(contract?.quotaDataVerified).toBe(false);
  }
  expect(providerRuntimeContract("codex")?.capabilities.parallelAccounts.state).toBe("supported");
  expect(providerRuntimeContract("claude-code")?.capabilities.parallelAccounts.state).toBe("unsupported");
  expect(providerRuntimeContract("cursor")?.capabilities.developerExecution.state).toBe("unsupported");
  expect(providerRuntimeContract("deepseek-dsh")?.capabilities.developerExecution.state).toBe("unsupported");
});

test("a Codex percent is not a remaining-request count and credits are not redeemed", () => {
  const window = interpretCodexRateLimit({ limitId: "codex", primary: { usedPercent: 40, windowDurationMins: 300, resetsAt: 1_700_000_000 } });
  expect(window.remainingRequests).toBeNull();
  expect(window.usedPercent).toBe(40);
  const redeemed = planProviderExecution({
    providerId: "codex", harnessId: "codex-a", accountId: "codex-a", boundAccountId: "codex-a", modelId: "gpt-6.1-sol",
    role: "developer", permissionMode: "auto", projectPath: "/tmp/project", taskId: "t", missionId: "m", runId: "r", attemptId: "a",
    profileDirectory: "/tmp/codex-a", homeAccessAccepted: true, transport: "live", installed: true,
  });
  expect(redeemed.ok).toBe(false);
  if (!redeemed.ok) expect(redeemed.code).toBe("live-not-authorized");
});

test("the disposable company scenario keeps every recorded check and starts no process", () => {
  const evidence = runProviderRuntimeScenario();
  expect(evidence.processStarted).toBe(false);
  const failed = Object.entries(evidence.checks).filter(([, ok]) => !ok).map(([name]) => name);
  expect(failed).toEqual([]);
});

test("readiness never reports an executable live provider", () => {
  const rows = readinessMatrix({
    codex: { installed: true, cliVersion: "0.0.0-fixture", authentication: "cli-reported" },
    gemini: { installed: false, authentication: "unknown" },
    cursor: { installed: true, authentication: "cli-reported" },
  });
  expect(rows.every((row) => row.executableNow === false && row.authorizedExecution === "not-authorized" && row.identity === "unknown")).toBe(true);
  expect(rows.find((row) => row.providerId === "gemini")?.developer).toBe("missing-cli");
  expect(rows.find((row) => row.providerId === "cursor")?.developer).toBe("blocked");
  expect(rows.find((row) => row.providerId === "codex")?.developer).toBe("needs-authorization");
});
