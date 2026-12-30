// FO-NATIVE004-SUPERVISOR-V2
// The native main thread is inside a synchronous FFI event loop. Its JS Worker
// callbacks cannot run there, so supervise the backend on a separate JS thread.
import { Worker, workerData } from "node:worker_threads";
import { dlopen } from "bun:ffi";
import { readFileSync, unlinkSync, writeSync } from "node:fs";

const { appEntrypointPath, libPath, startup, launcherPid } = workerData;
const native = dlopen(libPath, { forceExit: { args: ["i32"], returns: "void" } });
// Read the kernel parent identity, rather than a runtime-cached process.ppid.
const libc = dlopen("/usr/lib/libSystem.B.dylib", {
  getppid: { args: [], returns: "i32" },
  _exit: { args: ["i32"], returns: "void" },
});
let ownership;
let stopping = false;
// A worker console can queue on the event-loop thread that is blocked in
// Core. Flush lifecycle diagnostics directly before native _exit.
function diagnostic(fd, message) {
  try { writeSync(fd, message + "\n"); } catch { /* no console in some GUI launches */ }
}
function failed(code = 1, reason = "backend Worker stopped") {
  if (stopping) return;
  stopping = true;
  // Termination skips backend JS hooks. Never remove another core's credentials
  // (including a CLI daemon whose bind/handoff was refused).
  if (ownership) {
    try {
      const file = ownership.dataDir + "/agetor-core.json";
      const current = JSON.parse(readFileSync(file, "utf8"));
      if (current.pid === process.pid && current.pid === ownership.pid && current.token === ownership.token) unlinkSync(file);
    } catch { /* absent/unpublished credentials */ }
  }
  diagnostic(2, `[FO-NATIVE004] ${reason}; exiting launcher ${code}`);
  const status = code || 1;
  native.symbols.forceExit(status);
  // Core returns if NativeWrapper cannot be loaded. This worker cannot
  // terminate the native main thread via a worker-local process.exit().
  libc.symbols._exit(status);
}

try {
  if (libc.symbols.getppid() !== launcherPid) failed(1, "launcher lost during startup");
  const backend = new Worker(appEntrypointPath);
  backend.on("message", (message) => {
    if (message?.type === "fo-native004-credentials" && message.pid === process.pid
      && typeof message.dataDir === "string" && typeof message.token === "string") ownership = message;
  });
  backend.on("error", (err) => {
    failed(1, `backend Worker error: ${err?.message || err}`);
  });
  // An unexpected zero exit is not a successful application startup/quit.
  // Normal SDK quit exits the whole process directly, after synchronous hooks.
  backend.on("exit", (code) => {
    failed(code, `backend Worker exited: ${code}`);
  });
  // On parent loss, give the backend a bounded chance to release settled
  // sessions. A dead backend cannot defer shutdown indefinitely.
  let releasing = false;
  setInterval(() => {
    if (stopping || releasing) return;
    if (libc.symbols.getppid() === launcherPid) return;
    releasing = true;
    const timer = setTimeout(() => finish(), 1500);
    const onMessage = (message) => {
      if (message?.type !== "fo-native004-released") return;
      clearTimeout(timer);
      backend.off("message", onMessage);
      finish();
    };
    function finish() {
      backend.off("message", onMessage);
      failed(1, "native launcher owner exited");
    }
    backend.on("message", onMessage);
    try {
      backend.postMessage({ type: "fo-native004-release-settled" });
    } catch {
      clearTimeout(timer);
      finish();
    }
  }, 250);
  diagnostic(1, "FO-NATIVE004-SUPERVISOR-V2: backend supervision active");
  Atomics.store(new Int32Array(startup), 0, 1);
  Atomics.notify(new Int32Array(startup), 0);
} catch {
  failed(1);
}
