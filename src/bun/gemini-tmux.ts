import { prepareGeminiStdinLaunch, verifyGeminiStdinConfiguration } from "./gemini-stdin.ts";
import {
  existsSync,
  mkdirSync,
  watch as fsWatch,
  type FSWatcher,
  openSync as fsOpenSync,
  readSync as fsReadSync,
  closeSync as fsCloseSync,
  statSync as fsStatSync,
  readFileSync,
  writeFileSync,
  chmodSync,
  unlinkSync,
} from "node:fs";
import { StringDecoder } from "node:string_decoder";
import path from "node:path";
import { dataDir } from "./db.ts";
import { resolveTmuxBin, tmuxSocketArgs, spawnTmuxNewSession } from "./tmux-resolution.ts";
import { createDeathProbe } from "./session-liveness.ts";
import { SESSION_DIED_STATUS_PREFIX } from "../shared/types.ts";
import {
  DEATH_JSONL_QUIET_MS,
  DEATH_MISS_THRESHOLD,
  deathTickOutcome,
  fileWrittenWithin,
  killSessionByName,
  panePidFor,
  sessionExistsByName,
  sessionLiveness,
  sessionNameFor,
  type ChunkHandler,
  type SpawnedAgent,
} from "./claude-tmux.ts";
import { makeTerminator, type TerminationEvidence } from "./process-termination.ts";

/**
 * Driver that hosts a single `gemini` turn inside a per-task tmux session and
 * exposes structured streaming by tailing the newline-delimited JSON event
 * log gemini writes (via `--output-format stream-json`).
 *
 * Architecturally this is a near-clone of codex-tmux.ts: gemini's CLI is
 * one-shot per turn (`gemini -p ... --session-id|--resume ...` exits at end
 * of turn — there is no persistent REPL the way claude has), so the same
 * "host it in a *detached* tmux session so a mid-turn run survives an agetor
 * restart, reattach only while a turn is in flight" design applies.
 *
 * Two real differences from codex, both load-bearing:
 *
 *  1. Session id is self-issued, not discovered. Codex has to wait for its
 *     `thread.started` event to learn the thread id it must resume with
 *     next turn. Gemini's `--session-id <uuid>` lets agetor mint the uuid
 *     up front (mirrors claude's pattern — see `spawnAgent`'s gemini branch
 *     in agents.ts), so this driver never needs an `onSessionId` callback at
 *     all; verified empirically that `--resume <uuid>` on a later turn
 *     correctly recalls context established under `--session-id <uuid>` on
 *     an earlier one.
 *
 *  2. Prompt rides through a private manifest into the existing CLI's stdin.
 *     A small Bun transport supervisor suppresses user echoes/raw diagnostics
 *     before writing the recoverable NDJSON log. Interactive mode and upstream
 *     sandbox relaunch cannot meet this contract and are refused.
 *
 * The wrapper writes sanitized supervisor stdout to a per-run NDJSON log
 * and records the supervisor exit after its final write. Validated against gemini-cli
 * 0.54.0 — confirmed the stream-json output is flushed incrementally (not
 * buffered to process exit), so live tailing observes events as they happen.
 */

/* ────────────────────────────────────────────────────────────────────────── *
 * Paths (derivable from runId alone, so reattach can recompute them).
 * ────────────────────────────────────────────────────────────────────────── */

const GEMINI_LOG_DIR = path.join(dataDir, "gemini-logs");

export function geminiLogPath(runId: string): string {
  return path.join(GEMINI_LOG_DIR, `${runId}.jsonl`);
}
function ensureLogDir(): void {
  if (!existsSync(GEMINI_LOG_DIR)) mkdirSync(GEMINI_LOG_DIR, { recursive: true });
}

// Keep the exact selected model (including aliases) across a restart. The
// wrapper appends its exit code on a separate line only after the log closes.
function readGeminiReceipt(logPath: string): { model: string; exit: number | null } | null {
  try {
    const lines = readFileSync(`${logPath}.exit`, "utf8").split("\n");
    const model: unknown = JSON.parse(lines[0]!);
    if (typeof model !== "string" || !model.trim()) return null;
    const complete = lines.length === 3 && lines[2] === "" && /^(0|[1-9]\d{0,2})$/.test(lines[1]!);
    return { model, exit: complete ? Number(lines[1]) : null };
  } catch {
    return null;
  }
}

function selectedGeminiModel(argv: string[]): string {
  const flags = argv.flatMap((arg, index) => {
    if (arg === "-m" || arg === "--model") return [argv[index + 1]];
    if (/^(?:-m|--model)=/.test(arg)) return [arg.slice(arg.indexOf("=") + 1)];
    return [];
  });
  const model = flags[0]?.trim();
  if (flags.length !== 1 || !model || model.startsWith("-")) throw new Error("Gemini requires one explicit model.");
  return model;
}

/* ────────────────────────────────────────────────────────────────────────── *
 * Event mapping (gemini `stream-json` event → agetor RunEvent chunks).
 *
 * Event shapes below are the VERIFIED real output of `gemini --output-format
 * stream-json` (CLI 0.54.0), captured against the live API — not inferred
 * from docs. See gemini-tmux.test.ts for fixtures taken directly from that
 * spike.
 * ────────────────────────────────────────────────────────────────────────── */

interface GeminiEvent {
  type?: string;
  timestamp?: string;
  session_id?: string;
  model?: string;
  role?: "user" | "assistant" | string;
  content?: string;
  delta?: boolean;
  tool_name?: string;
  tool_id?: string;
  parameters?: unknown;
  status?: string;
  stats?: { tool_calls?: number; [k: string]: unknown };
  error?: { message?: string } | string;
  [k: string]: unknown;
}

/** Result of mapping one event line. `done` is set when the event terminates
 *  the turn — gemini's `result` event is the ONLY terminal event (no
 *  separate completed/failed event types the way codex has); `status`
 *  distinguishes success from failure. */
export interface GeminiMapResult {
  done?: number;
}

function errMessage(e: GeminiEvent["error"], fallback: string): string {
  if (!e) return fallback;
  if (typeof e === "string") return e;
  return e.message ?? fallback;
}

/**
 * Map a single parsed gemini `stream-json` event to zero or more chunks.
 * `seq` is a per-run monotonic counter (a `{ n }` box) used to build a
 * stable, unique `line_uuid` for events that carry no natural id (`result`,
 * top-level `error`). Deterministic across a reattach replay because it
 * counts file position, not wall-clock.
 *
 * line_uuid scheme: `${type}:${tool_id}` for tool events (distinct suffixes
 * for tool_use vs tool_result even though both key off the same `tool_id`,
 * mirroring codex's item.started/item.completed collision-avoidance);
 * `message:${seq.n++}` for streamed assistant text (gemini emits multiple
 * `delta:true` message chunks per turn, each needing its own key); `${type}:
 * ${seq.n++}` for id-less events (`result`, `error`).
 */
export function mapGeminiEvent(
  evt: GeminiEvent,
  onChunk: ChunkHandler,
  seq: { n: number },
): GeminiMapResult {
  const type = evt.type ?? "";
  switch (type) {
    case "init":
      // Session metadata banner — silent. Unlike codex's `thread.started`,
      // this carries no NEW information: agetor already knows the session
      // id (it self-issued it), so there's nothing to capture here.
      return {};

    case "message": {
      // The user's own outbound message is echoed back verbatim as a
      // role:"user" event — silent, since the orchestrator already records
      // the user's message as its own event before spawning; re-emitting it
      // here would duplicate it in the stream.
      if (evt.role !== "assistant") return {};
      if (evt.content) onChunk("assistant", evt.content, `message:${seq.n++}`);
      return {};
    }

    case "tool_use": {
      const id = typeof evt.tool_id === "string" ? evt.tool_id : `seq${seq.n++}`;
      onChunk("tool_use", JSON.stringify({
        id,
        name: evt.tool_name ?? "tool",
        input: evt.parameters ?? {},
        serverSide: false,
      }), `tool_use:${id}`);
      return {};
    }

    case "tool_result": {
      const id = typeof evt.tool_id === "string" ? evt.tool_id : `seq${seq.n++}`;
      const isError = evt.status !== "success";
      onChunk("tool_result", JSON.stringify({
        toolUseId: id,
        content: evt.output ?? evt.result ?? "",
        isError,
      }), `tool_result:${id}`);
      return {};
    }

    case "result": {
      const ok = evt.status === "success" && evt.error == null;
      if (!ok) {
        onChunk("stderr", errMessage(evt.error, `gemini turn failed (status: ${evt.status ?? "unknown"})`), `result:${seq.n++}`);
      }
      return { done: ok ? 0 : 1 };
    }

    case "error":
      // Top-level transport/model error (no item). A `result` with a
      // non-success status usually follows and carries the terminal `done`;
      // surface the message here regardless (forward-compat with a bare
      // top-level error that isn't followed by `result`).
      onChunk("stderr", errMessage(evt.error, "gemini error"), `error:${seq.n++}`);
      return {};

    default:
      // Unknown event types: silent forward-compat.
      return {};
  }
}

/* ────────────────────────────────────────────────────────────────────────── *
 * Session state + tailer.
 * ────────────────────────────────────────────────────────────────────────── */

interface GeminiSessionState {
  taskId: string;
  runId: string;
  sessionName: string;
  logPath: string;
  offset: number;
  /** Holds incomplete trailing UTF-8 byte sequences across reads so a
   *  multi-byte character split on a poll boundary isn't corrupted. */
  decoder: StringDecoder;
  partial: string;
  watcher: FSWatcher | null;
  pollTimer: ReturnType<typeof setInterval> | null;
  deathTimer: ReturnType<typeof setInterval> | null;
  seenLineUuids: Set<string>;
  seq: { n: number };
  onChunk: ChunkHandler;
  resolved: boolean;
  /** Set once a Stop begins: the vanished session is the Owner's doing, not a crash. */
  terminating?: boolean;
  lastCode: number | null;
  resolveDone: (code: number) => void;
  inputCleanup?: () => void;
  expectedSessionId?: string;
  expectedModel: string | null;
  initialized: boolean;
}

const geminiSessions = new Map<string, GeminiSessionState>(); // taskId -> state

const POLL_MS = 150;
const DEATH_POLL_MS = 400;
/** Grace after the tmux session disappears before we resolve, so the final
 *  appended bytes (the `result` event) are flushed and read. Poll + grace
 *  stay driver-local (gemini is one-shot, like codex); the death-decision
 *  inputs `DEATH_MISS_THRESHOLD` + `DEATH_JSONL_QUIET_MS` are imported from
 *  claude-tmux so all three watches share one `deathTickOutcome` contract
 *  and can't drift. */
const DEATH_GRACE_MS = 250;

function disposeGeminiState(state: GeminiSessionState): void {
  if (state.watcher) { try { state.watcher.close(); } catch { /* noop */ } state.watcher = null; }
  if (state.pollTimer) { clearInterval(state.pollTimer); state.pollTimer = null; }
  if (state.deathTimer) { clearInterval(state.deathTimer); state.deathTimer = null; }
}

/** Read all available bytes, including short reads at the final drain. */
function readGeminiLog(state: GeminiSessionState): void {
  let fd: number;
  try {
    const st = fsStatSync(state.logPath);
    if (st.size <= state.offset) return;
    fd = fsOpenSync(state.logPath, "r");
  } catch {
    return; // file not created yet, or transient stat error
  }
  try {
    const buf = Buffer.allocUnsafe(64 * 1024);
    let read: number;
    while ((read = fsReadSync(fd, buf, 0, buf.length, state.offset)) > 0) {
      state.offset += read;
      state.partial += state.decoder.write(buf.subarray(0, read));
    }
  } finally {
    fsCloseSync(fd);
  }
}

function flushGeminiLog(state: GeminiSessionState, sessionGone = false): void {
  if (state.resolved || state.terminating) return;
  const receipt = readGeminiReceipt(state.logPath);
  const final = sessionGone || receipt?.exit != null;
  readGeminiLog(state);
  if (final) state.partial += state.decoder.end();
  const lines = state.partial.split("\n");
  state.partial = final ? "" : lines.pop() ?? "";
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let evt: GeminiEvent;
    try {
      evt = JSON.parse(trimmed);
    } catch {
      // The supervisor emits only sanitized NDJSON. A truncated record
      // cannot be trusted or forwarded as raw text.
      state.onChunk("stderr", "Gemini stream is incomplete. Raw diagnostics withheld.");
      state.lastCode = 1;
      continue;
    }
    if (evt && typeof evt === "object") dispatchGeminiEvent(state, evt);
    if (state.terminating) return;
  }
  if (!final) return;
  if (receipt?.exit == null || receipt.model !== state.expectedModel) {
    state.onChunk("status", `${SESSION_DIED_STATUS_PREFIX}Gemini exited without a matching launch receipt — task blocked`);
  } else if (state.lastCode === null) {
    state.onChunk("status", `${SESSION_DIED_STATUS_PREFIX}Gemini exited without a structured result — task blocked`);
  } else if (receipt.exit !== 0 && state.lastCode === 0) {
    state.onChunk("stderr", `Gemini exited with code ${receipt.exit} after reporting success.`);
  }
  const success = state.initialized && state.lastCode === 0 && receipt?.exit === 0 && receipt.model === state.expectedModel;
  resolveGeminiDone(state, success ? 0 : 1);
}

function dispatchGeminiEvent(state: GeminiSessionState, evt: GeminiEvent): void {
  if (state.lastCode !== null && evt.type !== "error") {
    state.lastCode = 1;
    return;
  }
  if (evt.type === "init") {
    if (state.initialized || typeof evt.session_id !== "string" || !evt.session_id.trim()
        || (state.expectedSessionId && evt.session_id !== state.expectedSessionId)) {
      state.onChunk("status", `${SESSION_DIED_STATUS_PREFIX}approved Gemini session identity mismatch — task blocked`);
      return killGeminiState(state);
    }
    if (!state.expectedModel || evt.model !== state.expectedModel) {
      state.onChunk("status", `${SESSION_DIED_STATUS_PREFIX}approved Gemini model mismatch — task blocked`);
      return killGeminiState(state);
    }
    state.initialized = true;
  } else if (!state.initialized && (evt.type === "message" || evt.type === "tool_use" ||
      evt.type === "tool_result" || (evt.type === "result" && evt.status === "success"))) {
    state.onChunk("status", `${SESSION_DIED_STATUS_PREFIX}missing Gemini session identity — task blocked`);
    return killGeminiState(state);
  }
  // Wrap onChunk to apply the seenLineUuids dedup (idempotent reattach replay).
  const onChunk: ChunkHandler = (stream, data, lineUuid) => {
    if (lineUuid) {
      if (state.seenLineUuids.has(lineUuid)) return;
      state.seenLineUuids.add(lineUuid);
    }
    state.onChunk(stream, data, lineUuid);
  };
  const result = mapGeminiEvent(evt, onChunk, state.seq);
  // Warnings and sanitized stderr notices are nonterminal. A hard stream
  // error or a second terminal result cannot be undone by a late success.
  if (evt.type === "error" && evt.severity !== "warning") state.lastCode = 1;
  if (typeof result.done === "number") {
    state.lastCode = state.lastCode === null ? result.done : 1;
  }
}

function resolveGeminiDone(state: GeminiSessionState, code: number): void {
  if (state.resolved) return;
  state.resolved = true;
  disposeGeminiState(state);
  state.inputCleanup?.();
  geminiSessions.delete(state.taskId);
  // The run is terminal now: its events are persisted in run_events (the panel
  // replays from the DB, not the log) and reattach only applies to running
  // turns, so the per-run log file is dead weight. Prune it best-effort so
  // dataDir/gemini-logs/ doesn't grow unbounded. Timers are already cleared
  // above, so nothing will try to read it after this.
  removeGeminiLogs(state.logPath);
  state.resolveDone(code);
}

function removeGeminiLogs(logPath: string): void {
  try { unlinkSync(logPath); } catch { /* already gone */ }
  try { unlinkSync(`${logPath}.exit`); } catch { /* already gone */ }
}

/** Begin tailing the run's log + watching for session death. Shared by the
 *  spawn and reattach paths. Returns the `done` promise. */
function startGeminiTailer(state: GeminiSessionState): Promise<number> {
  const done = new Promise<number>((resolve) => {
    state.resolveDone = resolve;
  });
  geminiSessions.set(state.taskId, state);

  // Poll the log for appends. macOS FSEvents drops appends to a file written
  // by another process, so polling — not fs.watch — is the reliable backstop;
  // we add an fs.watch opportunistically once the file exists for low latency.
  state.pollTimer = setInterval(() => flushGeminiLog(state), POLL_MS);
  const tryWatch = () => {
    if (state.watcher || !existsSync(state.logPath)) return;
    try {
      state.watcher = fsWatch(state.logPath, () => flushGeminiLog(state));
    } catch { /* fall back to poll-only */ }
  };
  tryWatch();

  // The death watch catches a session lost before it wrote its exit code.
  // Only a definitive `gone` probe
  // (server up, this session absent) counts toward death — an `unreachable`
  // tmux hiccup on the shared socket resets the counter, and a gemini log
  // written a beat ago vetoes it — so a live one-shot run is never wrongly
  // torn down (mirrors codex-tmux's death watch; see `sessionLiveness`).
  // Fork-free liveness — see `createDeathProbe`: a `kill(pid, 0)` on the
  // pane's process per tick; the `has-session` fork only confirms a dead pid
  // or re-validates periodically.
  const probe = createDeathProbe({
    sessionName: state.sessionName,
    authoritative: sessionLiveness,
    resolvePid: panePidFor,
  });
  let misses = 0;
  // Guards a tick against overlapping the previous one now that the
  // authoritative probe is awaited (no timeout — an owner decision, see
  // docs/plans/fix-task-details-load-delay.md §8): without it, a stalled
  // tmux round-trip could let a second 400ms tick start concurrently and
  // double-count a `wait` outcome. The decision logic itself is unchanged.
  let tickInFlight = false;
  state.deathTimer = setInterval(() => {
    if (tickInFlight) return;
    tickInFlight = true;
    void (async () => {
      try {
        if (state.terminating) return;
        tryWatch();
        const liveness = await probe.probe();
        const outcome = deathTickOutcome({
          liveness,
          logFresh: liveness === "gone" && fileWrittenWithin(state.logPath, DEATH_JSONL_QUIET_MS),
          misses,
          threshold: DEATH_MISS_THRESHOLD,
        });
        if (outcome === "reset") { misses = 0; return; }
        if (outcome === "wait") { misses++; return; }
        setTimeout(() => flushGeminiLog(state, true), DEATH_GRACE_MS);
        if (state.deathTimer) { clearInterval(state.deathTimer); state.deathTimer = null; }
      } catch {
        /* never crash the watch */
      } finally {
        tickInFlight = false;
      }
    })();
  }, DEATH_POLL_MS);

  return done;
}

/* ────────────────────────────────────────────────────────────────────────── *
 * Spawn / reattach.
 * ────────────────────────────────────────────────────────────────────────── */

const sq = (s: string) => `'${s.replace(/'/g, "'\\''")}'`;

// `spawnTmuxNewSession` (launches gemini's detached hosting session) lives in
// tmux-resolution.ts — shared verbatim with codex-tmux.ts/cursor-tmux.ts.

export interface GeminiLaunchOptions {
  authorize?: () => boolean;
  taskId: string;
  runId: string;
  /** Headless argv from buildCommand; -p has an empty value. User bytes are off argv. */
  argv: string[];
  promptText: string;
  expectedSessionId?: string;
  /** Env to forward into the gemini process (GEMINI_CLI_HOME + harness env). */
  env: Record<string, string>;
  cwd: string;
  onChunk: ChunkHandler;
}

/**
 * Spawn one gemini turn in a detached tmux session and start tailing its
 * `stream-json` log. Returns a `SpawnedAgent` whose `done` resolves when the
 * turn ends with matching metadata, a successful result, and a clean exit.
 */
export async function spawnGeminiViaTmux(opts: GeminiLaunchOptions): Promise<SpawnedAgent> {
  verifyGeminiStdinConfiguration(opts.cwd, opts.env, opts.argv);
  const expectedModel = selectedGeminiModel(opts.argv);
  ensureLogDir();
  const logPath = geminiLogPath(opts.runId);
  const sessionName = sessionNameFor(opts.taskId);

  const tmux = resolveTmuxBin();
  // Only fixed supervisor code and a private manifest path reach tmux argv.
  const input = prepareGeminiStdinLaunch(path.join(dataDir, "gemini-inputs"), opts.argv, opts.promptText);
  const receiptPath = `${logPath}.exit`;
  // The supervisor command starts with exec. Run it in a subshell so that
  // the wrapper can record its actual status without exposing the prompt.
  const inner = `( ${input.command} ) > ${sq(logPath)} 2>/dev/null; echo $? >> ${sq(receiptPath)}`;
  const envArgs: string[] = [];
  // Forward PATH so gemini's own shell-tool invocations resolve dev binaries,
  // plus the harness env (GEMINI_CLI_HOME) that controls gemini's login/history.
  if (process.env.PATH) { envArgs.push("-e", `PATH=${process.env.PATH}`); }
  for (const [k, v] of Object.entries(opts.env)) envArgs.push("-e", `${k}=${v}`);

  const args = [
    ...tmuxSocketArgs(),
    "new-session", "-d", "-s", sessionName,
    "-x", "200", "-y", "50",
    "-c", opts.cwd,
    ...envArgs,
    "--", "sh", "-c", inner,
  ];
  let res;
  let created = false;
  try {
    writeFileSync(receiptPath, JSON.stringify(expectedModel) + "\n", { mode: 0o600, flag: "wx" });
    created = true;
    writeFileSync(logPath, "", { mode: 0o600 });
    chmodSync(logPath, 0o600);
    await killSessionByName(sessionName);
    res = await spawnTmuxNewSession(tmux, args, opts.authorize);
  } finally {
    if (res?.status !== 0) {
      input.cleanup();
      if (created) removeGeminiLogs(logPath);
    }
  }

  const state: GeminiSessionState = {
    taskId: opts.taskId,
    runId: opts.runId,
    sessionName,
    logPath,
    inputCleanup: input.cleanup,
    expectedSessionId: opts.expectedSessionId,
    expectedModel,
    initialized: false,
    offset: 0,
    decoder: new StringDecoder("utf8"),
    partial: "",
    watcher: null,
    pollTimer: null,
    deathTimer: null,
    seenLineUuids: new Set(),
    seq: { n: 0 },
    onChunk: opts.onChunk,
    resolved: false,
    lastCode: null,
    resolveDone: () => { /* replaced in startGeminiTailer */ },
  };

  if (res.status !== 0) {
    // tmux failed to launch the session — surface stderr and resolve failed
    // synchronously so the run doesn't hang in `running`.
    const detail = (res.stderr || "tmux new-session failed").trim();
    opts.onChunk("stderr", `failed to start gemini session: ${detail}`, undefined);
    const done = Promise.resolve(1);
    return { kill: () => { /* nothing to kill */ }, writeInput: () => false, done };
  }

  const done = startGeminiTailer(state);
  return {
    kill: () => killGeminiState(state),
    terminate: () => geminiTerminator(state)(),
    // gemini doesn't accept conversational input mid-turn; follow-ups are
    // delivered as fresh `--resume` turns (new run rows) by the orchestrator.
    writeInput: () => false,
    done,
  };
}

// The orchestrator distinguishes cancellation from failure. A late result
// must not fulfill done before the terminator confirms the process is gone.
const geminiTerminators = new WeakMap<GeminiSessionState, () => Promise<TerminationEvidence>>();

/** One terminator per session: a stop kills the tmux session, escalates, and settles only when the process is gone. */
function geminiTerminator(state: GeminiSessionState): () => Promise<TerminationEvidence> {
  let terminator = geminiTerminators.get(state);
  if (!terminator) {
    terminator = makeTerminator({
      sessionName: state.sessionName,
      begin: () => { state.terminating = true; },
      settle: () => resolveGeminiDone(state, 1),
    });
    geminiTerminators.set(state, terminator);
  }
  return terminator;
}

/** `kill` is a synchronous `SpawnedAgent` field; the confirmed stop is `terminate`. */
function killGeminiState(state: GeminiSessionState): void {
  void geminiTerminator(state)().catch(() => undefined);
}

export interface GeminiReattachOptions {
  expectedSessionId?: string;
  taskId: string;
  runId: string;
  sessionName: string;
  onChunk: ChunkHandler;
  /** Dedup keys already persisted for this task's runs, so re-reading the log
   *  from offset 0 doesn't double-emit events streamed before the restart. */
  seenLineUuids: Set<string>;
}

/**
 * Reattach to a gemini turn whose tmux session survived an agetor restart.
 * Re-tails the run's log from offset 0 (deduping via `seenLineUuids`) and
 * resolves `done` when the turn finishes. Returns null when the session is no
 * longer alive (caller should orphan the run).
 */
export async function reattachGeminiSession(opts: GeminiReattachOptions): Promise<SpawnedAgent | null> {
  if (!(await sessionExistsByName(opts.sessionName))) return null;
  const logPath = geminiLogPath(opts.runId);
  const state: GeminiSessionState = {
    taskId: opts.taskId,
    runId: opts.runId,
    sessionName: opts.sessionName,
    logPath,
    expectedSessionId: opts.expectedSessionId,
    expectedModel: readGeminiReceipt(logPath)?.model ?? null,
    initialized: false,
    offset: 0,
    decoder: new StringDecoder("utf8"),
    partial: "",
    watcher: null,
    pollTimer: null,
    deathTimer: null,
    seenLineUuids: opts.seenLineUuids,
    seq: { n: 0 },
    onChunk: opts.onChunk,
    resolved: false,
    lastCode: null,
    resolveDone: () => { /* replaced in startGeminiTailer */ },
  };
  const done = startGeminiTailer(state);
  return {
    kill: () => killGeminiState(state),
    terminate: () => geminiTerminator(state)(),
    writeInput: () => false,
    done,
  };
}

/** True when a live gemini tail is registered for this task. */
export function geminiSessionActive(taskId: string): boolean {
  return geminiSessions.has(taskId);
}

/**
 * Tear down a task's gemini session: kill the tmux session and dispose the
 * in-memory tailer. Best-effort and non-throwing — called from deleteTask /
 * archiveTask and on a cross-kind agent switch. Safe to call when no gemini
 * session exists (kills any stray session under the task's name too).
 */
export async function dropGeminiSession(taskId: string): Promise<void> {
  const state = geminiSessions.get(taskId);
  if (state) {
    await geminiTerminator(state)();
    return;
  }
  await killSessionByName(sessionNameFor(taskId));
}
