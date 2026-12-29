import { afterAll, test, expect } from "bun:test";
import { mkdtempSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const root = mkdtempSync(path.join(tmpdir(), "agetor-antigravity-tmux-"));
process.env.AGETOR_DATA_DIR = root;

const {
  antigravityExitPath, antigravityLogPath, antigravityPromptPath,
  mapAntigravityEvent, spawnAntigravityViaTmux,
} = await import("./antigravity-tmux.ts");
import type { RunEventStream } from "../shared/types.ts";

type Chunk = { stream: RunEventStream; data: string; lineUuid?: string };
function collect() {
  const chunks: Chunk[] = [];
  const onChunk = (stream: RunEventStream, data: string, lineUuid?: string) =>
    chunks.push({ stream, data, lineUuid });
  return { chunks, onChunk };
}

test("init captures conversation_id as sessionId", () => {
  const { chunks, onChunk } = collect();
  const res = mapAntigravityEvent(
    {
      event: "init",
      conversation_id: "test-conv-1234",
      init: { model: "gemini-3.8-flash-high", cwd: "/tmp" },
    },
    onChunk,
    0,
  );
  expect(chunks).toHaveLength(0);
  expect(res.sessionId).toBe("test-conv-1234");
  expect(res.done).toBeUndefined();
});

test("agent_response step_update emits assistant chunk with text_delta", () => {
  const { chunks, onChunk } = collect();
  const res = mapAntigravityEvent(
    {
      event: "step_update",
      step_update: {
        step_index: 1,
        state: "ACTIVE",
        step_type: "agent_response",
        text_delta: "Hello from Antigravity!",
      },
    },
    onChunk,
    1,
  );
  expect(chunks).toEqual([
    {
      stream: "assistant",
      data: "Hello from Antigravity!",
      lineUuid: "antigravity:1",
    },
  ]);
  expect(res.assistantTextEmitted).toBe(true);
});

test("tool step_update emits tool_use on ACTIVE and tool_result on DONE", () => {
  const { chunks: chunks1, onChunk: onChunk1 } = collect();
  mapAntigravityEvent(
    {
      event: "step_update",
      step_update: {
        step_index: 2,
        state: "ACTIVE",
        step_type: "tool",
        tool_name: "view_file",
        tool_info: { name: "view_file", parameters: { AbsolutePath: "/path/to/file" } },
      },
    },
    onChunk1,
    2,
  );
  expect(chunks1).toHaveLength(1);
  expect(chunks1[0]?.stream).toBe("tool_use");
  expect(chunks1[0]?.lineUuid).toBe("tool_use:step_2");
  expect(JSON.parse(chunks1[0]!.data)).toMatchObject({
    id: "step_2",
    name: "view_file",
    input: { AbsolutePath: "/path/to/file" },
  });

  const { chunks: chunks2, onChunk: onChunk2 } = collect();
  mapAntigravityEvent(
    {
      event: "step_update",
      step_update: {
        step_index: 2,
        state: "DONE",
        step_type: "tool",
        tool_name: "view_file",
        tool_info: { name: "view_file", output: "file contents here" },
      },
    },
    onChunk2,
    3,
  );
  expect(chunks2).toHaveLength(1);
  expect(chunks2[0]?.stream).toBe("tool_result");
  expect(chunks2[0]?.lineUuid).toBe("tool_result:step_2");
  expect(JSON.parse(chunks2[0]!.data)).toMatchObject({
    toolUseId: "step_2",
    content: "file contents here",
    isError: false,
  });
});

test("result event with SUCCESS resolves done: 0", () => {
  const { chunks, onChunk } = collect();
  const res = mapAntigravityEvent(
    {
      event: "result",
      result: {
        conversation_id: "test-conv-1234",
        status: "SUCCESS",
        response: "All done!\n",
      },
    },
    onChunk,
    4,
    true, // prior assistant text already emitted
  );
  expect(chunks).toHaveLength(0);
  expect(res.done).toBe(0);
  expect(res.sessionId).toBe("test-conv-1234");
});

test("result event with SUCCESS and no prior assistant text emits final response", () => {
  const { chunks, onChunk } = collect();
  const res = mapAntigravityEvent(
    {
      event: "result",
      result: {
        conversation_id: "test-conv-1234",
        status: "SUCCESS",
        response: "Direct response",
      },
    },
    onChunk,
    5,
    false,
  );
  expect(chunks).toEqual([
    {
      stream: "assistant",
      data: "Direct response",
      lineUuid: "antigravity:result:5",
    },
  ]);
  expect(res.done).toBe(0);
});

test("result event with ERROR emits stderr and resolves done: 1", () => {
  const { chunks, onChunk } = collect();
  const res = mapAntigravityEvent(
    {
      event: "result",
      result: {
        conversation_id: "test-conv-1234",
        status: "ERROR",
        error: "Quota exceeded",
      },
    },
    onChunk,
    6,
  );
  expect(chunks).toEqual([
    {
      stream: "stderr",
      data: "Quota exceeded",
      lineUuid: "antigravity:result:6",
    },
  ]);
  expect(res.done).toBe(1);
});

test("a contradictory SUCCESS carrying an error is not a successful turn", () => {
  const { chunks, onChunk } = collect();
  const result = mapAntigravityEvent({
    event: "result", result: { status: "SUCCESS", error: "operation failed" },
  }, onChunk, 0);
  expect(result.done).toBe(1);
  expect(chunks[0]).toMatchObject({ stream: "stderr", data: "operation failed" });
});

// Only simulate tmux itself. Never execute the supplied command or start a server.
// The delayed pane lookup keeps a Stop in progress across a normal polling tick.
const tmux = path.join(root, "tmux");
writeFileSync(tmux, `#!/bin/sh
case " $* " in
  *" has-session "*) echo "no such session" >&2; exit 1 ;;
  *" list-panes "*) /bin/sleep 0.4 ;;
esac
exit 0
`, { mode: 0o700 });
afterAll(() => unlinkSync(tmux));

async function replay(log: string, exit: number | null, stop = false) {
  const { chunks, onChunk } = collect();
  const runId = crypto.randomUUID();
  const previous = process.env.FORGEORBIT_TMUX_BIN;
  process.env.FORGEORBIT_TMUX_BIN = tmux;
  try {
    const agent = await spawnAntigravityViaTmux({
      taskId: runId, runId, argv: ["inert-worker"], env: {}, cwd: root, promptText: "fixture", onChunk,
    });
    const stopping = stop ? agent.terminate!() : null;
    writeFileSync(antigravityLogPath(runId), log);
    // A closed log has already been quiet for the death watch's entire window.
    utimesSync(antigravityLogPath(runId), 1, 1);
    if (exit !== null) writeFileSync(antigravityExitPath(runId), String(exit));
    const code = await agent.done;
    if (stopping) await stopping;
    return { code, chunks };
  } finally {
    if (previous === undefined) delete process.env.FORGEORBIT_TMUX_BIN;
    else process.env.FORGEORBIT_TMUX_BIN = previous;
    for (const file of [antigravityPromptPath(runId), antigravityLogPath(runId), antigravityExitPath(runId)]) {
      try { unlinkSync(file); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
  }
}

const success = JSON.stringify({ event: "result", result: { status: "SUCCESS", response: "final ✓" } });

test("exit zero without a complete structured result fails", async () => {
  const { code, chunks } = await replay('{"event":"init"}\n{"event":"result"', 0);
  expect(code).toBe(1);
  expect(chunks.some(c => c.stream === "stderr" && /result/i.test(c.data))).toBe(true);
});

test("a final result without a newline is delivered exactly once at EOF", async () => {
  const { code, chunks } = await replay(success, 0);
  expect(code).toBe(0);
  expect(chunks.filter(c => c.stream === "assistant").map(c => c.data)).toEqual(["final ✓"]);
});

test("a normal streamed turn keeps the assistant response and settles successfully", async () => {
  const step = { event: "step_update", step_update: { step_type: "agent_response", text_delta: "final ✓" } };
  const { code, chunks } = await replay(JSON.stringify(step) + "\n" + success + "\n", 0);
  expect(code).toBe(0);
  expect(chunks.filter(c => c.stream === "assistant").map(c => c.data)).toEqual(["final ✓"]);
});

test("a late result cannot erase an earlier error", async () => {
  const { code, chunks } = await replay('{"event":"error","error":"failed"}\n' + success, 0);
  expect(code).toBe(1);
  expect(chunks.some(c => c.stream === "stderr" && c.data === "failed")).toBe(true);
});

test("an unterminated cancellation overrides an earlier success", async () => {
  const { code, chunks } = await replay(success + '\n{"event":"result","result":{"status":"CANCELED"}}', 0);
  expect(code).toBe(1);
  expect(chunks.some(c => c.stream === "stderr" && c.data.includes("CANCELED"))).toBe(true);
});

test("a successful result cannot override a failing process exit", async () => {
  expect((await replay(success + "\n", 1)).code).toBe(1);
});

test("a vanished process without an exit receipt cannot confirm a successful result", async () => {
  expect((await replay(success + "\n", null)).code).toBe(1);
});

test("Stop wins over a successful response received during termination", async () => {
  expect((await replay(success + "\n", 0, true)).code).toBe(1);
});
