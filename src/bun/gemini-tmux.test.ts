import { afterAll, test, expect } from "bun:test";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// db.ts captures AGETOR_DATA_DIR at first import; gemini-tmux imports dataDir
// from it. Set a temp dir before importing.
process.env.AGETOR_DATA_DIR = mkdtempSync(path.join(tmpdir(), "agetor-gemini-tmux-"));

process.env.HOME = process.env.AGETOR_DATA_DIR;
process.env.FORGEORBIT_DATA_DIR = process.env.AGETOR_DATA_DIR;
const { mapGeminiEvent, geminiLogPath, reattachGeminiSession, spawnGeminiViaTmux } = await import("./gemini-tmux.ts");
import type { RunEventStream } from "../shared/types.ts";

type Chunk = { stream: RunEventStream; data: string; lineUuid?: string };
function collect() {
  const chunks: Chunk[] = [];
  const onChunk = (stream: RunEventStream, data: string, lineUuid?: string) =>
    chunks.push({ stream, data, lineUuid });
  return { chunks, onChunk };
}

// Event fixtures below are taken verbatim from a real spike against
// `gemini --output-format stream-json` (CLI 0.54.0, live API) — not
// inferred from docs. See CLAUDE.md's "Agent command shape" section.

test("init is silent (agetor already knows the session id — it self-issued it)", () => {
  const { chunks, onChunk } = collect();
  const r = mapGeminiEvent(
    { type: "init", timestamp: "2026-08-06T15:11:57.646Z", session_id: "b89c9f01-1938-474f-b8be-19be0dc071ad", model: "auto" },
    onChunk,
    { n: 0 },
  );
  expect(chunks).toHaveLength(0);
  expect(r.done).toBeUndefined();
});

test("message role:user is silent (the orchestrator already recorded it before spawning)", () => {
  const { chunks, onChunk } = collect();
  mapGeminiEvent(
    { type: "message", role: "user", content: "Reply with exactly the word PONG and nothing else." },
    onChunk,
    { n: 0 },
  );
  expect(chunks).toHaveLength(0);
});

test("message role:assistant maps to an assistant chunk", () => {
  const { chunks, onChunk } = collect();
  mapGeminiEvent({ type: "message", role: "assistant", content: "PONG", delta: true }, onChunk, { n: 0 });
  expect(chunks).toEqual([{ stream: "assistant", data: "PONG", lineUuid: "message:0" }]);
});

test("multiple assistant message deltas get distinct sequential line_uuids", () => {
  const { chunks, onChunk } = collect();
  const seq = { n: 0 };
  mapGeminiEvent({ type: "message", role: "assistant", content: "I have created the file " }, onChunk, seq);
  mapGeminiEvent({ type: "message", role: "assistant", content: "`created.txt`." }, onChunk, seq);
  expect(chunks.map((c) => c.lineUuid)).toEqual(["message:0", "message:1"]);
});

test("tool_use maps to a tool_use chunk keyed by tool_id", () => {
  const { chunks, onChunk } = collect();
  mapGeminiEvent(
    {
      type: "tool_use",
      tool_name: "write_file",
      tool_id: "write_file__5lh6ryus",
      parameters: { file_path: "created.txt", content: "DONE" },
    },
    onChunk,
    { n: 0 },
  );
  expect(chunks).toHaveLength(1);
  expect(chunks[0]?.stream).toBe("tool_use");
  expect(chunks[0]?.lineUuid).toBe("tool_use:write_file__5lh6ryus");
  expect(JSON.parse(chunks[0]!.data)).toMatchObject({
    id: "write_file__5lh6ryus",
    name: "write_file",
    input: { file_path: "created.txt", content: "DONE" },
  });
});

test("tool_result (success) maps to a tool_result chunk with isError:false", () => {
  const { chunks, onChunk } = collect();
  mapGeminiEvent({ type: "tool_result", tool_id: "write_file__5lh6ryus", status: "success" }, onChunk, { n: 0 });
  expect(chunks).toHaveLength(1);
  expect(chunks[0]?.stream).toBe("tool_result");
  expect(chunks[0]?.lineUuid).toBe("tool_result:write_file__5lh6ryus");
  expect(JSON.parse(chunks[0]!.data)).toMatchObject({ toolUseId: "write_file__5lh6ryus", isError: false });
});

test("tool_result with a non-success status marks the chunk as an error", () => {
  const { chunks, onChunk } = collect();
  mapGeminiEvent({ type: "tool_result", tool_id: "write_file__abc", status: "failed" }, onChunk, { n: 0 });
  expect(JSON.parse(chunks[0]!.data).isError).toBe(true);
});

test("tool_use then tool_result for the SAME tool_id produce distinct line_uuids", () => {
  // The whole point of the `${type}:${tool_id}` scheme: unlike codex's
  // command_execution (one event → two chunks with an explicit :use/:result
  // suffix), gemini emits tool_use and tool_result as SEPARATE events that
  // happen to share the same tool_id — the event-type prefix alone is
  // enough to keep them from colliding under the (run_id, line_uuid)
  // unique index.
  const { chunks, onChunk } = collect();
  const seq = { n: 0 };
  mapGeminiEvent({ type: "tool_use", tool_name: "write_file", tool_id: "w1", parameters: {} }, onChunk, seq);
  mapGeminiEvent({ type: "tool_result", tool_id: "w1", status: "success" }, onChunk, seq);
  expect(chunks.map((c) => c.lineUuid)).toEqual(["tool_use:w1", "tool_result:w1"]);
});

test("result with status:success resolves done=0 and emits nothing", () => {
  const { chunks, onChunk } = collect();
  const r = mapGeminiEvent(
    { type: "result", status: "success", stats: { total_tokens: 11969, tool_calls: 0 } },
    onChunk,
    { n: 0 },
  );
  expect(r.done).toBe(0);
  expect(chunks).toHaveLength(0);
});

test("result with a non-success status emits stderr and resolves done=1", () => {
  const { chunks, onChunk } = collect();
  const r = mapGeminiEvent(
    { type: "result", status: "error", error: { message: "503 Service Unavailable" } },
    onChunk,
    { n: 0 },
  );
  expect(r.done).toBe(1);
  expect(chunks).toEqual([{ stream: "stderr", data: "503 Service Unavailable", lineUuid: "result:0" }]);
});

test("a Gemini result cannot report success alongside an error", () => {
  const { chunks, onChunk } = collect();
  const result = mapGeminiEvent({ type: "result", status: "success", error: { message: "failure" } }, onChunk, { n: 0 });
  expect(result.done).toBe(1);
  expect(chunks[0]?.stream).toBe("stderr");
});

test("result with a non-success status and no error field falls back to a generic message", () => {
  const { chunks, onChunk } = collect();
  mapGeminiEvent({ type: "result", status: "turn_limit_exceeded" }, onChunk, { n: 0 });
  expect(chunks[0]?.data).toBe("gemini turn failed (status: turn_limit_exceeded)");
});

test("top-level error event emits stderr without resolving the turn", () => {
  const { chunks, onChunk } = collect();
  const r = mapGeminiEvent({ type: "error", error: "transport error" }, onChunk, { n: 0 });
  expect(r.done).toBeUndefined();
  expect(chunks).toEqual([{ stream: "stderr", data: "transport error", lineUuid: "error:0" }]);
});

test("id-less events (result, error) get a deterministic per-run seq suffix", () => {
  const { chunks, onChunk } = collect();
  const seq = { n: 0 };
  mapGeminiEvent({ type: "error", error: "first" }, onChunk, seq);
  mapGeminiEvent({ type: "error", error: "second" }, onChunk, seq);
  // Two distinct keys → both rows survive INSERT OR IGNORE on (run_id, line_uuid).
  expect(chunks.map((c) => c.lineUuid)).toEqual(["error:0", "error:1"]);
});

test("unknown event types are silent forward-compat", () => {
  const { chunks, onChunk } = collect();
  mapGeminiEvent({ type: "some_future_event", foo: "bar" }, onChunk, { n: 0 });
  expect(chunks).toHaveLength(0);
});

test("geminiLogPath is derivable from runId alone (so reattach can recompute it)", () => {
  const p = geminiLogPath("run-xyz");
  expect(p.endsWith(path.join("gemini-logs", "run-xyz.jsonl"))).toBe(true);
});

/* ────────────────────────────────────────────────────────────────────────── *
 * spawnGeminiViaTmux's `new-session` argv — same regression guard codex-tmux
 * has (codex-tmux.test.ts: "spawnCodexViaTmux's new-session argv pins -x 200
 * -y 50"), plus gemini's own real behavioral delta: no stdin redirect, since
 * the prompt already rides in argv (`-p <prompt>`) rather than a piped
 * promptfile the way codex's `< promptfile` does. A fake `tmux` (a script
 * under a `#!` shebang) logs the full argv of every invocation and always
 * fails `new-session`, which makes spawnGeminiViaTmux bail out synchronously
 * right after logging (no tailer, no timers to clean up) — same trick
 * codex-tmux.test.ts and claude-turn-routing.test.ts use for their fake tmux.
 * ────────────────────────────────────────────────────────────────────────── */

function fakeFailingTmuxBin(): { bin: string; logPath: string } {
  const dir = mkdtempSync(path.join(tmpdir(), "agetor-gemini-faketmux-"));
  const bin = path.join(dir, "tmux");
  const logPath = path.join(dir, "log.jsonl");
  writeFileSync(
    bin,
    `#!${process.execPath}\n` +
      `import { appendFileSync } from "node:fs";\n` +
      `const argv = process.argv.slice(2);\n` +
      `appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({ argv }) + "\\n");\n` +
      `process.exit(1);\n`,
  );
  chmodSync(bin, 0o755);
  return { bin, logPath };
}

function readArgvLog(logPath: string): Array<{ argv: string[] }> {
  return readFileSync(logPath, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
}

test("spawnGeminiViaTmux's new-session argv pins -x 200 -y 50 and forwards GEMINI_CLI_HOME via -e", async () => {
  const { bin, logPath } = fakeFailingTmuxBin();
  const prevBin = process.env.FORGEORBIT_TMUX_BIN;
  process.env.FORGEORBIT_TMUX_BIN = bin;
  try {
    const { chunks, onChunk } = collect();
    const taskId = `task-geminisize-${randomUUID()}`;
    const runId = `run-geminisize-${randomUUID()}`;
    await spawnGeminiViaTmux({
      taskId,
      runId,
      promptText: "fixture prompt",
      argv: ["gemini", "-m", "gemini-3.1-pro-preview", "--output-format", "stream-json", "--yolo", "--skip-trust", "-p", ""],
      env: { GEMINI_CLI_HOME: process.env.AGETOR_DATA_DIR!, GEMINI_CLI_SYSTEM_SETTINGS_PATH: path.join(process.env.AGETOR_DATA_DIR!, "system.json"), GEMINI_CLI_SYSTEM_DEFAULTS_PATH: path.join(process.env.AGETOR_DATA_DIR!, "defaults.json") },
      cwd: "/tmp",
      onChunk,
    });
    // Sanity: the deliberately-failing new-session surfaced as a stderr chunk
    // (proves we exercised the real spawn path, not a short-circuit).
    expect(chunks.some((c) => c.stream === "stderr")).toBe(true);
    expect(existsSync(geminiLogPath(runId))).toBe(false);
    expect(existsSync(geminiLogPath(runId) + ".exit")).toBe(false);

    const entries = readArgvLog(logPath);
    const newSession = entries.find((e) => e.argv.includes("new-session"));
    expect(newSession).toBeDefined();
    const argv = newSession!.argv;

    const xIdx = argv.indexOf("-x");
    const yIdx = argv.indexOf("-y");
    expect(xIdx).toBeGreaterThan(-1);
    expect(yIdx).toBeGreaterThan(-1);
    expect(argv[xIdx + 1]).toBe("200");
    expect(argv[yIdx + 1]).toBe("50");

    // GEMINI_CLI_HOME forwarded as its own -e flag (harness env), distinct
    // from the separately-forwarded PATH -e.
    const envIdx = argv.findIndex((a, i) => a === "-e" && argv[i + 1] === `GEMINI_CLI_HOME=${process.env.AGETOR_DATA_DIR}`);
    expect(envIdx).toBeGreaterThan(-1);

    // The shell invokes the fixed stdin supervisor, keeping user bytes off argv.
    // The private input manifest never becomes a prompt argv token in via `<`.
    const innerIdx = argv.indexOf("sh") !== -1 ? argv.lastIndexOf("-c") : -1;
    expect(innerIdx).toBeGreaterThan(-1);
    const inner = argv[innerIdx + 1]!;
    expect(inner).not.toContain("<");
    expect(inner).not.toContain("fixture prompt");
    expect(inner).toContain("payload.json");
    expect(inner).toContain("Bun.spawn");
  } finally {
    if (prevBin === undefined) delete process.env.FORGEORBIT_TMUX_BIN;
    else process.env.FORGEORBIT_TMUX_BIN = prevBin;
  }
});

// Run the fixed stdin supervisor with a disposable local emitter. The shim
// reports a successful tmux creation independently of the worker's exit.
const fixtureHome = process.env.AGETOR_DATA_DIR!;
const shim = path.join(fixtureHome, "gemini-fake-tmux");
writeFileSync(shim, `#!/bin/sh
case " $* " in
  *" new-session "*)
    while [ "$#" -gt 0 ] && [ "$1" != "--" ]; do shift; done
    shift
    "$@"
    ;;
  *" has-session "*"=fixture-reattach "*) exit 0 ;;
  *" has-session "*) echo "no such session" >&2; exit 1 ;;
  *" list-panes "*) /bin/sleep 0.35 ;;
esac
exit 0
`, { mode: 0o700 });
afterAll(() => unlinkSync(shim));

const sessionId = randomUUID();
const init = { type: "init", session_id: sessionId, model: "gemini-2.5-pro" };
const success = { type: "result", status: "success" };

async function runFixture(events: object[], options: { exit?: number; stop?: boolean; model?: string } = {}) {
  const runId = randomUUID();
  const worker = path.join(fixtureHome, `${runId}.ts`);
  writeFileSync(worker, `await Bun.stdin.text();
    for (const event of ${JSON.stringify(events)}) console.log(JSON.stringify(event));
    process.exit(${options.exit ?? 0});`);
  const { chunks, onChunk } = collect();
  const previous = process.env.FORGEORBIT_TMUX_BIN;
  process.env.FORGEORBIT_TMUX_BIN = shim;
  try {
    const agent = await spawnGeminiViaTmux({
      taskId: runId, runId, expectedSessionId: sessionId, promptText: "synthetic fixture", cwd: fixtureHome,
      argv: [process.execPath, worker, "-m", options.model ?? init.model, "--session-id", sessionId,
        "--output-format", "stream-json", "-p", ""],
      env: {
        GEMINI_CLI_HOME: fixtureHome,
        GEMINI_CLI_SYSTEM_SETTINGS_PATH: path.join(fixtureHome, "system.json"),
        GEMINI_CLI_SYSTEM_DEFAULTS_PATH: path.join(fixtureHome, "defaults.json"),
      },
      onChunk,
    });
    const stopping = options.stop ? agent.terminate!() : null;
    if (existsSync(geminiLogPath(runId))) utimesSync(geminiLogPath(runId), 1, 1);
    const code = await agent.done;
    if (stopping) await stopping;
    expect(existsSync(geminiLogPath(runId))).toBe(false);
    expect(existsSync(geminiLogPath(runId) + ".exit")).toBe(false);
    return { code, chunks };
  } finally {
    if (previous === undefined) delete process.env.FORGEORBIT_TMUX_BIN;
    else process.env.FORGEORBIT_TMUX_BIN = previous;
    unlinkSync(worker);
  }
}

test("Gemini accepts the exact requested alias and a nonfatal warning", async () => {
  const { code, chunks } = await runFixture([
    { ...init, model: "auto" }, { type: "error", severity: "warning" },
    { type: "message", role: "assistant", content: "ok" }, success,
  ], { model: "auto" });
  expect(code).toBe(0);
  expect(chunks.filter(c => c.stream === "assistant").map(c => c.data)).toEqual(["ok"]);
});

test("Gemini requires a matching init before accepting a response", async () => {
  const { code, chunks } = await runFixture([{ type: "message", role: "assistant", content: "unbound" }, success]);
  expect(code).toBe(1);
  expect(chunks.some(c => c.stream === "assistant")).toBe(false);
});

test("Gemini refuses a different model, including an implicit fallback to auto", async () => {
  const { code, chunks } = await runFixture([{ ...init, model: "auto" }, success]);
  expect(code).toBe(1);
  expect(chunks.some(c => c.stream === "status" && /model/i.test(c.data))).toBe(true);
});

test("Gemini requires the expected session and model metadata", async () => {
  expect((await runFixture([{ ...init, session_id: randomUUID() }, success])).code).toBe(1);
  expect((await runFixture([{ type: "init", session_id: sessionId }, success])).code).toBe(1);
});

test("Gemini cannot settle successfully before a failing supervisor exit", async () => {
  expect((await runFixture([init, success], { exit: 53 })).code).toBe(1);
});

test("Gemini exit zero alone is not completion", async () => {
  expect((await runFixture([init])).code).toBe(1);
});

test("Gemini discards assistant and tool activity after a terminal result", async () => {
  for (const event of [
    { type: "message", role: "assistant", content: "late content" },
    { type: "tool_use", tool_name: "read_file" },
  ]) {
    const { code, chunks } = await runFixture([init, success, event]);
    expect(code).toBe(1);
    expect(chunks.some(chunk => chunk.stream === "assistant" && chunk.data === "late content")).toBe(false);
  }
});

test("Gemini requires a declared warning for a nonfatal error event", async () => {
  expect((await runFixture([init, { type: "error", message: "unclassified" }, success])).code).toBe(1);
});

test("Gemini rejects an error severity or conflicting terminal results despite exit zero", async () => {
  expect((await runFixture([init, { type: "error", severity: "error" }, success])).code).toBe(1);
  expect((await runFixture([init, success, { type: "result", status: "error" }])).code).toBe(1);
});

test("Gemini Stop owns settlement even if a success races with termination", async () => {
  expect((await runFixture([init, success], { stop: true })).code).toBe(1);
});

test("Gemini reattach checks the stored session and model and deduplicates replay at EOF", async () => {
  const previous = process.env.FORGEORBIT_TMUX_BIN;
  process.env.FORGEORBIT_TMUX_BIN = shim;
  try {
    for (const metadata of [init, { ...init, session_id: randomUUID() }, { ...init, model: "auto" }]) {
      const runId = randomUUID();
      const log = geminiLogPath(runId);
      const { chunks, onChunk } = collect();
      mkdirSync(path.dirname(log), { recursive: true });
      writeFileSync(log, [metadata, { type: "message", role: "assistant", content: "seen" }, success]
        .map(event => JSON.stringify(event)).join("\n"));
      writeFileSync(log + ".exit", JSON.stringify(init.model) + "\n0\n");
      const agent = await reattachGeminiSession({
        expectedSessionId: sessionId, runId, taskId: runId, sessionName: "fixture-reattach",
        seenLineUuids: new Set(["message:0"]), onChunk,
      });
      expect(await agent?.done).toBe(metadata === init ? 0 : 1);
      expect(chunks.some(c => c.stream === "assistant")).toBe(false);
      expect(existsSync(log)).toBe(false);
      expect(existsSync(log + ".exit")).toBe(false);
    }
  } finally {
    if (previous === undefined) delete process.env.FORGEORBIT_TMUX_BIN;
    else process.env.FORGEORBIT_TMUX_BIN = previous;
  }
});
