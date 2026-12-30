import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

// Electrobun 2.0.8 core archive members, before the private build projection.
const launcherHash = "8afb61682280f0f2bd82abaad23996d043781cf23cd132a2bbfa2a8b8cd001c7";
const utilsHash = "b76658c1a5f67f46a6d31e14862ff8ee24be0b828400ec1101b3f49125ed3eed";
const supervisor = path.resolve(import.meta.dirname, "../patches/electrobun-2.0.8/lifecycle-supervisor.js");

function checked(source: string, hash: string) {
  if (createHash("sha256").update(source).digest("hex") !== hash) throw new Error("NATIVE-004: unreviewed Electrobun source; rebase lifecycle integration");
  return source;
}
function replace(source: string, before: string, after: string) {
  if (source.split(before).length !== 2) throw new Error("NATIVE-004: ambiguous lifecycle patch");
  return source.replace(before, after);
}
function reviewedLauncher() {
  const sdk = process.env.FORGEORBIT_SDK_ROOT;
  if (!sdk || !path.isAbsolute(sdk)) throw new Error("NATIVE-004: reviewed SDK root required");
  const pkg = path.resolve(import.meta.dirname, "../node_modules/electrobun/package.json");
  if (JSON.parse(readFileSync(pkg, "utf8")).version !== "2.0.8") throw new Error("NATIVE-004: unreviewed Electrobun version");
  return checked(readFileSync(path.join(sdk, "core/main.js"), "utf8"), launcherHash);
}

// Reconstruct the exact launcher from the packaged identity on every check.
// Neither post-build verification nor runtime needs a QA environment flag.
function qaBundle(resources: string) {
  const { identifier } = JSON.parse(readFileSync(path.join(resources, "version.json"), "utf8"));
  if (typeof identifier !== "string" || !identifier) throw new Error("NATIVE-004: missing packaged identifier");
  return identifier === "app.forgeorbit.qa";
}

export function patchLauncher(source: string, qa = false): string {
  source = checked(source, launcherHash);
  source = replace(source, 'import { spawn } from "child_process";', `import { spawn } from "child_process";
import { Worker as Supervisor } from "node:worker_threads";`);
  return replace(source, "  new Worker(appEntrypointPath, {});", `  // FO-NATIVE004-LAUNCHER-V2
  const lifecycle = dlopen(absoluteCoreLibPath, { forceExit: { args: ["i32"], returns: "void" } });
  function startupFailure() {
    lifecycle.symbols.forceExit(1);
    process.exit(1);
  }
  // Bun only permits the main thread to change the process-wide mask.
  ${qa ? "process.umask(0o077);" : ""}
  const launcherPid = process.ppid;
  if (launcherPid <= 1 || process.env.ELECTROBUN_LAUNCHER_PID !== String(launcherPid)) startupFailure();
  const startup = new SharedArrayBuffer(4);
  new Supervisor(join(resourcesDir, "forgeorbit-lifecycle.js"), {
    workerData: { appEntrypointPath, libPath: absoluteCoreLibPath, startup, launcherPid }
  });
  // Establish supervision before entering the blocking native event loop.
  Atomics.wait(new Int32Array(startup), 0, 0, 10000);
  if (Atomics.load(new Int32Array(startup), 0) !== 1) startupFailure();`);
}

/** Apply to the privately staged SDK before Hutch creates its devkit. */
export function patchUtils(source: string): string {
  source = checked(source, utilsHash);
  source = replace(source, "let isQuitting = false;", `console.log("FO-NATIVE004-UTILS-V2: synchronous native cleanup installed");
let isQuitting = false;
let nativeCleanupStarted = false;
function cleanupNativeBackend(code: number) {
  if (nativeCleanupStarted) return;
  nativeCleanupStarted = true;
  // Native shutdown ends in _exit. Only the non-native fallback runs Bun's hooks.
  process.emit("exit", code);
}
function failNativeBackend(code: number) {
  if (!native) return;
  try { cleanupNativeBackend(code); } finally { native.symbols.forceExit(code); }
}
// Run before the SDK's stopEventLoop handler can end the main thread with
// status zero. Fatal errors must never prompt for an interactive quit.
if (native) process.prependListener("uncaughtException", (error) => {
  console.error("[FO-NATIVE004] uncaught backend exception", error);
  failNativeBackend(1);
});`);
  // Preserve requestQuitApproval, veto, cancellation and updater reservations.
  // Cleanup belongs after an approval is consumed, never when it is reserved.
  source = replace(source, "\t\t\tffi.request.quitGracefully({ code, timeoutMs: 5000 });", `\t\t\tcleanupNativeBackend(code);
\t\t\tffi.request.quitGracefully({ code, timeoutMs: 5000 });`);
  return replace(source, "\tif (native) {\n\t\tif (isQuitting) {", `\tif (native) {
\t\tif (code || !Reflect.get(globalThis, Symbol.for("forgeorbit.native.backendReady"))) {
\t\t\tfailNativeBackend(code || 1);
\t\t\treturn;
\t\t}
\t\tif (isQuitting) {`);
}

/** Post-build, before signing. Only write to the copied Resources directory. */
export async function installLauncherLifecycle(resources: string) {
  const file = path.join(resources, "main.js");
  const original = reviewedLauncher();
  if (readFileSync(file, "utf8") !== original) throw new Error("NATIVE-004: unreviewed packaged launcher");
  writeFileSync(file, patchLauncher(original, qaBundle(resources)));
  writeFileSync(path.join(resources, "forgeorbit-lifecycle.js"), readFileSync(supervisor));
  console.log("[FO-NATIVE004] launcher integration installed");
}

export function verifyLauncherLifecycle(resources: string) {
  if (readFileSync(path.join(resources, "main.js"), "utf8") !== patchLauncher(reviewedLauncher(), qaBundle(resources))) {
    throw new Error("NATIVE-004: launcher integration missing or changed");
  }
  // Standalone ESM keeps this byte check independent of the host Bun version.
  if (!readFileSync(path.join(resources, "forgeorbit-lifecycle.js")).equals(readFileSync(supervisor))) {
    throw new Error("NATIVE-004: supervisor integration missing or changed");
  }
}

export function verifyNativeLifecyclePackage(appCode: string) {
  verifyLauncherLifecycle(path.dirname(appCode));
  const backend = readFileSync(path.join(appCode, "bun/index.js"), "utf8");
  if (!backend.includes("FO-NATIVE004-UTILS-V2") || !backend.includes("forgeorbit.native.backendReady")
    || !backend.includes("[FO-NATIVE004] uncaught backend exception")) {
    throw new Error("NATIVE-004: backend lifecycle transform missing");
  }
}
