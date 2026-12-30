import { expect, test } from "bun:test";
import { dlopen, ptr } from "bun:ffi";
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { installLauncherLifecycle, patchLauncher, patchUtils, verifyLauncherLifecycle, verifyNativeLifecyclePackage } from "../../scripts/electrobun-lifecycle.ts";
import { verifiedSdkRoot } from "../../scripts/electrobun-sdk.ts";
import { acquireNativeInstanceLock } from "./native-instance-lock.ts";
import { NATIVE_QA_STUB } from "./native-qa-environment.ts";
import { coreCredsPath, readCoreCreds, writeCoreCreds } from "./core-creds.ts";

const repo = path.resolve(import.meta.dirname, "../..");
const sdk = verifiedSdkRoot(repo);
const core = path.join(sdk, "core");
const api = path.join(core, "api/sdks/main");
const utils = path.join(api, "core/Utils.ts");
const root = realpathSync(mkdtempSync(path.join(tmpdir(), "fo-native004-fix01-")));
chmodSync(root, 0o700);
const macos = path.join(root, "Fixture.app/Contents/MacOS");
const resources = path.join(root, "Fixture.app/Contents/Resources");
const appCode = path.join(resources, "app/bun");
for (const dir of [macos, appCode, path.join(root, "evidence")]) mkdirSync(dir, { recursive: true });
console.log("NATIVE004 synthetic evidence:", path.join(root, "evidence"));
// Exercise the admitted launcher, Bun and Core. Only the UI wrapper is
// synthetic: it models a blocking native event loop without creating windows.
for (const file of ["launcher", "libElectrobunCore.dylib", "bun"]) {
  const origin = file === "bun" ? path.join(sdk, "bun/bun-darwin-aarch64/bun") : path.join(core, file);
  const target = path.join(macos, file);
  execFileSync("/bin/cp", ["-c", origin, target]);
  if (!readFileSync(origin).equals(readFileSync(target))) throw new Error("Copied SDK input differs: " + file);
}
const cSource = path.join(root, "native-fixture.c");
writeFileSync(cSource, `#include <unistd.h>
#include <stdio.h>
#include <stdatomic.h>
static atomic_int stopped = 0;
void startEventLoop(const char *id, const char *name, const char *channel) {
  printf("SYNTHETIC_NATIVE_LOOP pid=%d\\n", getpid()); fflush(stdout);
  while (!stopped) usleep(10000);
}
void stopEventLoop(void) { stopped = 1; }
void waitForShutdownComplete(int ms) {}
void forceExit(int code) { _exit(code); }
`);
execFileSync("/usr/bin/clang", ["-dynamiclib", cSource, "-o", path.join(macos, "libNativeWrapper.dylib")]);
// No Info.plist, registration or native UI. The exact QA identifier selects
// the same private file creation policy as the guarded packaged application.
const versionPath = path.join(resources, "version.json");
const metadata = { identifier: "app.forgeorbit.qa", name: "Fixture", channel: "dev" };
writeFileSync(versionPath, JSON.stringify(metadata));
writeFileSync(path.join(resources, "build.json"), JSON.stringify({
  mainProcess: "bun", defaultRenderer: "native", availableRenderers: ["native"], updateAuthority: "none",
  runtime: { rpcTransport: "native", exitOnLastWindowClosed: false },
}));
const evidence: unknown[] = [];

function environment(data: string) {
  const home = path.join(data, "home"); mkdirSync(home, { recursive: true });
  const stub = path.join(root, "stub"); writeFileSync(stub, NATIVE_QA_STUB, { mode: 0o700 });
  const env: Record<string, string> = { HOME: home, PATH: "/usr/bin:/bin:/usr/sbin:/sbin", SHELL: "/bin/sh",
    TMPDIR: home, AGETOR_DATA_DIR: data, FORGEORBIT_DATA_DIR: data, AGETOR_API_PORT: "0", FORGEORBIT_API_PORT: "0",
    AGETOR_USAGE_OFFLINE: "1", AGETOR_DISABLE_UPDATES: "1", FORGEORBIT_USAGE_OFFLINE: "1", FORGEORBIT_DISABLE_UPDATES: "1" };
  for (const kind of ["CLAUDE", "CODEX", "CURSOR", "GEMINI", "FX", "ANTIGRAVITY"]) env[`AGETOR_${kind}_DRIVER`] = "fake";
  for (const kind of ["CLAUDE", "CODEX", "CURSOR", "GEMINI", "FX", "ANTIGRAVITY", "TMUX", "NOTIFIER", "DISCLAIM"]) env[`AGETOR_${kind}_BIN`] = stub;
  for (const key of ["CODEX_HOME", "CLAUDE_CONFIG_DIR", "CURSOR_CONFIG_DIR", "GEMINI_CLI_HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME"]) env[key] = home;
  return env;
}

async function bundle(mode: string) {
  const entry = path.join(root, "entry.ts");
  const bootstrap = mode.startsWith("qa-") ? "native-qa-bootstrap.ts" : "native-bootstrap.ts";
  // Inject after the actual launcher supplies its metadata. It deliberately
  // replaces both values inherited from the harness before spawning Bun.
  const change: Record<string, string> = {
    "qa-bad-parent": 'process.env.ELECTROBUN_LAUNCHER_PID = "1";',
    "qa-bad-root": 'process.env.ELECTROBUN_INSTALL_ROOT_NAME = "stable";',
    "qa-missing-parent": "delete process.env.ELECTROBUN_LAUNCHER_PID;",
    "qa-missing-root": "delete process.env.ELECTROBUN_INSTALL_ROOT_NAME;",
  };
  // Flush the synthetic backend's console through its own descriptors.
  // A nested worker cannot rely on the native main thread draining console
  // messages while it is blocked in the C fixture, or after Core calls _exit.
  const diagnostic = `
    import { writeSync } from "node:fs";
    console.log = (...args) => writeSync(1, args.join(" ") + "\\n");
    console.error = (...args) => writeSync(2, args.join(" ") + "\\n");
  `;
  writeFileSync(entry, diagnostic + (mode === "worker-startup-error" ? "throw new Error('synthetic Worker startup error');"
    : `${change[mode] ?? ""}\nawait import(${JSON.stringify(path.join(repo, "src/bun", bootstrap))});`));
  const inert = `
    import { parentPort } from 'node:worker_threads';
    parentPort?.on('message', (message) => {
      if (message?.type !== 'fo-native004-release-settled') return;
      console.log('RELEASE_ACK');
      parentPort.postMessage({ type: 'fo-native004-released' });
    });
    import { writeCoreCreds } from ${JSON.stringify(path.join(repo, "src/bun/core-creds.ts"))};
    import { markNativeBackendReady, ownNativeCredentials } from ${JSON.stringify(path.join(repo, "src/bun/native-runtime-cleanup.ts"))};
    import { startApiServer } from ${JSON.stringify(path.join(repo, "src/bun/server.ts"))};
    import { quit, requestQuitApproval, cancelQuitApproval, quitAfterApproval } from ${JSON.stringify(utils)};
    import { electrobunEventEmitter } from ${JSON.stringify(path.join(api, "events/eventEmitter.ts"))};
    import { appendFileSync, existsSync } from 'node:fs';
    import { readRpcTransport } from ${JSON.stringify(path.join(api, "core/RpcTransportConfig.ts"))};
    import { dlopen, CString, ptr } from 'bun:ffi';
    const mode = ${JSON.stringify(mode)};
    if (mode === 'qa-restart' && (process.env.ELECTROBUN_LAUNCHER_PID || process.env.ELECTROBUN_INSTALL_ROOT_NAME)) {
      throw new Error('launcher metadata leaked to QA runtime');
    }
    const hooks = process.env.FORGEORBIT_DATA_DIR + '/exit-hooks.log';
    process.on('exit', code => appendFileSync(hooks, String(code) + '\\n'));
    if (mode === 'fallback') process.on('exit', () => console.log('FALLBACK_EXIT_CALLBACK'));
    if (mode === 'zero-refusal') process.exit(0);
    // Core now owns RPC. Exercise its actual transport selection before
    // publishing READY and verify that no SDK socket was opened.
    const core = dlopen(${JSON.stringify(path.join(macos, "libElectrobunCore.dylib"))}, {
      setWebviewHostTransportEnabled: { args: ['bool'], returns: 'bool' },
      configureWebviewRuntime: { args: ['u32','ptr','ptr'], returns: 'bool' },
      getHostTransportDebugJSON: { args: [], returns: 'ptr' },
      freeCoreString: { args: ['ptr'], returns: 'void' },
    });
    const transport = readRpcTransport();
    const blank = new Uint8Array(1);
    if (transport !== 'native' || !core.symbols.setWebviewHostTransportEnabled(false)
      || !core.symbols.configureWebviewRuntime(0, ptr(blank), ptr(blank))) throw new Error('native transport unavailable');
    const state = core.symbols.getHostTransportDebugJSON();
    if (!state) throw new Error('missing transport state');
    const { socketListenerStarted, socketPort } = JSON.parse(new CString(state).toString());
    core.symbols.freeCoreString(state);
    if (socketListenerStarted !== false || socketPort !== 0) throw new Error('unexpected SDK listener');
    let api;
    try { api = startApiServer(); } catch { console.error('SYNTHETIC_API_BIND_REFUSED'); process.exit(1); }
    const token = 'synthetic-native004-token';
    ownNativeCredentials(process.env.FORGEORBIT_DATA_DIR!, token, () => api.stop(true));
    writeCoreCreds({port:api.port,token,pid:process.pid,kind:'app',version:'fixture',startedAt:Date.now()});
    markNativeBackendReady();
    console.log('READY ' + JSON.stringify({pid:process.pid,api:api.port,transport,socketListenerStarted,socketPort}));
    if (mode === 'veto' || mode === 'fatal-veto') {
      let attempts = 0;
      electrobunEventEmitter.on('before-quit', event => { event.response = {allow: mode !== 'fatal-veto' && ++attempts > 1}; });
    }
    setTimeout(() => {
      if (mode === 'launcher-crash') return;
      if (mode === 'exception') throw new Error('synthetic backend exception');
      if (mode === 'rejection') { Promise.reject(new Error('synthetic rejection')); return; }
      if (mode === 'termination') { parentPort!.postMessage({type:'synthetic-terminate'}); return; }
      if (mode === 'backend-exit' || mode === 'fatal-veto') process.exit(23);
      if (mode === 'approved-code') {
        const approval = requestQuitApproval();
        if (!approval) throw new Error('approval was not reserved');
        quitAfterApproval(approval, 23);
      }
      if (mode === 'cancel-approval') {
        const approval = requestQuitApproval();
        if (!approval) throw new Error('approval was not reserved');
        cancelQuitApproval(approval);
        if (existsSync(hooks) || !existsSync(process.env.FORGEORBIT_DATA_DIR + '/agetor-core.json')) throw new Error('reservation ran cleanup');
        console.log('CANCEL_PRESERVED');
      }
      if (mode === 'crash') { const {dlopen}=require('bun:ffi'); dlopen('/usr/lib/libSystem.B.dylib',{_exit:{args:['i32'],returns:'void'}}).symbols._exit(29); }
      quit();
      if (mode === 'veto') {
        if (existsSync(hooks) || !existsSync(process.env.FORGEORBIT_DATA_DIR + '/agetor-core.json')) throw new Error('quit veto ran cleanup');
        console.log('QUIT_VETO_PRESERVED');
        setTimeout(quit, 120);
      }
    }, 120);
  `;
  const built = await Bun.build({ entrypoints: [entry], target: "bun", outdir: appCode,
    naming: "index.js", define: { __FORGEORBIT_NATIVE_QA_ROOT__: JSON.stringify(root) },
    // Same externals as the production electrobun build (electrobun.config.ts).
    // Without them the bundle walks the lazy browser-automation graph and tries
    // to resolve playwright-core's optional chromium-bidi (not installed here).
    external: ["playwright", "playwright-core", "@xenova/transformers", "onnxruntime-node", "onnxruntime-web"],
    plugins: [{ name: "synthetic-native-only", setup(build) {
      build.onLoad({ filter: /\/sdks\/main\/core\/Utils\.ts$/ }, args => {
        if (args.path !== utils) throw new Error("Unexpected SDK Utils entrypoint");
        return { contents: patchUtils(readFileSync(args.path, "utf8")), loader: "ts" };
      });
      build.onResolve({ filter: /^\.\/index\.ts$/ }, args => args.importer.endsWith("native-bootstrap.ts") ? { path: "inert", namespace: "fixture" } : undefined);
      build.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ loader: "ts", contents: inert }));
      build.onResolve({ filter: /proc\/native$/ }, () => ({ path: "native", namespace: "native" }));
      build.onLoad({ filter: /.*/, namespace: "native" }, () => ({ loader: "ts", contents: mode === "fallback" ? "export const ffi = {}; export const native = null;" : `
        import {dlopen} from 'bun:ffi';
        const core = dlopen(${JSON.stringify(path.join(macos, "libElectrobunCore.dylib"))}, {
          quitGracefully:{args:['i32','i32'],returns:'void'}
        });
        export const ffi = {request:{quitGracefully({code,timeoutMs}) {core.symbols.quitGracefully(code,timeoutMs);}}};
        export const native = dlopen(${JSON.stringify(path.join(macos, "libNativeWrapper.dylib"))}, {
          forceExit:{args:['i32'],returns:'void'}
        });
        // Simulate SDK handler order. If this listener runs first the test
        // must fail, including when the native loop wins the exit race.
        process.on('uncaughtException', () => native.symbols.forceExit(90));` }));
    } }] });
  expect(built.success, built.logs.join("\n")).toBe(true);
}

async function gone(pid: number, timeout = 3000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    try { process.kill(pid, 0); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") return true;
      throw error;
    }
    await Bun.sleep(20);
  }
  return false;
}

// A captured PID alone is insufficient after the launcher dies. Read the
// actual executable from the kernel and compare the whole private bundle path.
const libproc = dlopen("/usr/lib/libproc.dylib", {
  proc_pidpath: { args: ["i32", "ptr", "u32"], returns: "i32" },
});
function signalFixture(pid: number, executable: "bun" | "launcher", log: string) {
  const buffer = Buffer.alloc(4096);
  const size = libproc.symbols.proc_pidpath(pid, ptr(buffer), buffer.length);
  const match = size > 0 && buffer.toString("utf8", 0, size) === path.join(macos, executable);
  appendFileSync(log, `\nCleanup pid=${pid} executable=${executable} verified=${match} pathBytes=${size}\n`);
  if (!match) return false;
  try { process.kill(pid, "SIGKILL"); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
  return true;
}

async function launch(mode: string, env: Record<string, string>, timeout = 8000) {
  // Only this newly spawned synthetic fixture can receive the timeout signal.
  // Upstream ignores SIGTERM, so its baseline hang requires SIGKILL.
  const result = spawnSync(path.join(macos, "launcher"), [], { cwd: macos, env, encoding: "utf8", timeout, killSignal: "SIGKILL" });
  const log = path.join(root, "evidence", `${mode}.log`);
  writeFileSync(log, result.stdout + result.stderr + "\n" + JSON.stringify({
    pid: result.pid, status: result.status, signal: result.signal, error: result.error?.message,
  }));
  // An upstream baseline parent can leave its Bun child alive. This PID came
  // from the private fixture launcher just spawned above, never a system scan.
  if (result.error) {
    const childPid = Number(result.stderr.match(/Child process spawned with PID (\d+)/)?.[1]);
    if (childPid > 0) {
      signalFixture(childPid, "bun", log);
      expect(await gone(childPid), readFileSync(log, "utf8")).toBe(true);
    }
  }
  return result;
}
function lockFree(data: string) {
  try { const release = acquireNativeInstanceLock(data); release(); return true; } catch { return false; }
}
function portFree(port: number) {
  try { const server = Bun.serve({ hostname: "127.0.0.1", port, reusePort: false, fetch: () => new Response() }); server.stop(true); return true; } catch { return false; }
}

test("native launcher source and Utils are version checked", () => {
  expect(() => patchLauncher(readFileSync(path.join(core, "main.js"), "utf8") + "\n")).toThrow("unreviewed");
  expect(() => patchUtils(readFileSync(utils, "utf8") + "\n")).toThrow("unreviewed");
});

test("actual SDK launcher and Bun: failures exit while synthetic native main thread blocks; cleanup, refusal and restart", async () => {
  // Baseline: the unmodified SDK keeps the launcher alive after Worker refusal.
  copyFileSync(path.join(core, "main.js"), path.join(resources, "main.js"));
  writeFileSync(path.join(appCode, "index.js"), "console.log('BASELINE_REFUSED'); process.exit(17);");
  const baseline = await launch("baseline", environment(path.join(root, "baseline")), 3000);
  expect(baseline.error?.message).toContain("ETIMEDOUT");
  expect(baseline.stdout).toContain("BASELINE_REFUSED");
  // The baseline cannot shut down normally after losing its Worker.
  const baselineBackendPid = Number(baseline.stderr.match(/Child process spawned with PID (\d+)/)?.[1]);
  expect(baselineBackendPid).toBeGreaterThan(0);
  for (const pid of [baseline.pid, baselineBackendPid]) expect(() => process.kill(pid, 0)).toThrow();
  evidence.push({ mode: "baseline", launcherPid: baseline.pid, backendPid: baselineBackendPid,
    bothPidsGoneAfterSyntheticTimeout: true, signal: baseline.signal, timeout: !!baseline.error });
  await installLauncherLifecycle(resources);
  verifyLauncherLifecycle(resources);
  writeFileSync(versionPath, JSON.stringify({ ...metadata, identifier: "app.forgeorbit.qa.invalid" }));
  expect(() => verifyLauncherLifecycle(resources)).toThrow("launcher integration missing or changed");
  writeFileSync(versionPath, JSON.stringify(metadata));
  // Simulate reparenting before supervision is installed. No backend may start.
  const mainFile = path.join(resources, "main.js");
  const originalMain = readFileSync(mainFile, "utf8");
  writeFileSync(mainFile, originalMain.replace('const launcherPid = process.ppid;', 'const launcherPid = 1;'));
  expect(() => verifyLauncherLifecycle(resources)).toThrow("launcher integration missing or changed");
  const earlyOrphan = await launch("early-parent-loss", environment(path.join(root, "early-parent-loss")));
  expect(earlyOrphan.error).toBeUndefined();
  expect(earlyOrphan.status).toBe(1);
  expect(earlyOrphan.stdout).not.toContain("backend supervision active");
  evidence.push({mode:"early-parent-loss",status:earlyOrphan.status,backendStarted:false,mechanism:"fixture injects kernel-parent result 1 before supervisor creation"});
  writeFileSync(mainFile, originalMain);
  // Test-only trigger: terminate exactly the backend owned by this supervisor.
  const supervisor = path.join(resources, "forgeorbit-lifecycle.js");
  const originalSupervisor = readFileSync(supervisor, "utf8");
  const clean = ["normal", "veto", "restart", "cancel-approval"];
  const explicitCode = ["backend-exit", "fatal-veto", "approved-code"];
  for (const mode of ["qa-refusal", "qa-bad-parent", "qa-bad-root", "qa-missing-parent", "qa-missing-root", "qa-bad-mask",
    "worker-startup-error", "zero-refusal", "exception", "rejection", "termination", "api-bind", "lock-busy",
    "crash", ...explicitCode, ...clean]) {
    const data = path.join(root, mode); const env = environment(data);
    await bundle(mode);
    if (mode === "normal") verifyNativeLifecyclePackage(path.dirname(appCode));
    if (mode === "qa-bad-mask") {
      // A stricter, but unexpected, process mask also fails before SQLite.
      writeFileSync(mainFile, originalMain.replace("process.umask(0o077)", "process.umask(0o177)"));
      expect(() => verifyLauncherLifecycle(resources)).toThrow("launcher integration missing or changed");
    }
    if (mode === "termination") {
      writeFileSync(supervisor, originalSupervisor.replace('backend.on("message", (message) => {', 'backend.on("message", (message) => { if (message?.type === "synthetic-terminate") { backend.terminate(); return; }'));
      expect(() => verifyLauncherLifecycle(resources)).toThrow("supervisor integration missing or changed");
    }
    let held: (() => void) | undefined;
    let blocker: ReturnType<typeof Bun.serve> | undefined;
    if (mode === "qa-refusal") delete env.AGETOR_CODEX_DRIVER;
    if (mode === "lock-busy") held = acquireNativeInstanceLock(data);
    if (mode === "api-bind") {
      blocker = Bun.serve({ hostname: "127.0.0.1", port: 0, reusePort: false, fetch: () => new Response("synthetic blocker") });
      env.AGETOR_API_PORT = env.FORGEORBIT_API_PORT = String(blocker.port);
    }
    if (mode === "api-bind" || mode === "lock-busy") writeCoreCreds({port:blocker?.port ?? 1,token:'synthetic-other-owner',pid:process.pid,kind:'app',version:'fixture',startedAt:Date.now()}, data);
    const result = await launch(mode, env);
    try {
      expect(result.error, result.stderr).toBeUndefined();
      expect(result.signal).toBeNull();
      expect(result.status, mode + "\n" + result.stdout + result.stderr).toBe(clean.includes(mode) ? 0 : explicitCode.includes(mode) ? 23 : mode === "crash" ? 29 : 1);
      const backendPid = Number(result.stderr.match(/Child process spawned with PID (\d+)/)?.[1]);
      expect(backendPid).toBeGreaterThan(0);
      for (const pid of [result.pid, backendPid]) expect(() => process.kill(pid, 0)).toThrow();
      expect(result.stdout.match(/backend supervision active/g)).toHaveLength(1);
      const readyLine = result.stdout.split("\n").find(line => line.startsWith("READY "));
      const ready = readyLine ? JSON.parse(readyLine.slice(6)) : undefined;
      const refused = mode.startsWith("qa-") || ["worker-startup-error", "zero-refusal", "api-bind", "lock-busy"].includes(mode);
      expect(Boolean(ready), result.stderr).toBe(!refused);
      if (mode.startsWith("qa-")) {
        const stage = mode === "qa-refusal" ? "environment" : mode === "qa-bad-mask" ? "umask" : "launcher";
        expect(result.stderr).toContain("QA artifact refused launch without its isolated environment " + stage);
      }
      if (mode === "worker-startup-error") expect(result.stderr).toContain("synthetic Worker startup error");
      if (mode === "api-bind") expect(result.stderr).toContain("SYNTHETIC_API_BIND_REFUSED");
      if (mode === "lock-busy") expect(result.stderr).toContain("desktop startup refused");
      if (mode === "exception") expect(result.stderr).toContain("uncaught backend exception");
      if (mode === "rejection") expect(result.stderr).toContain("fatal unhandled backend rejection");
      if (mode === "cancel-approval") expect(result.stdout).toContain("CANCEL_PRESERVED");
      const hooks = path.join(data, "exit-hooks.log");
      if (clean.includes(mode) || explicitCode.includes(mode) || ["zero-refusal", "exception", "rejection", "api-bind"].includes(mode)) {
        expect(readFileSync(hooks, "utf8")).toBe(result.status + "\n");
      }
      const credentials = existsSync(coreCredsPath(data));
      // A process-wide _exit cannot execute JS cleanup; stale creds are detected
      // by liveness/auth checks and replaced by the next successful owner.
      expect(credentials).toBe(["crash", "api-bind", "lock-busy"].includes(mode));
      if (mode === "api-bind" || mode === "lock-busy") expect(readCoreCreds(data)?.token).toBe('synthetic-other-owner');
      if (mode === "veto") expect(result.stdout).toContain("QUIT_VETO_PRESERVED");
      expect(lockFree(data)).toBe(mode !== "lock-busy");
      if (ready) {
        expect(ready.pid).toBe(backendPid);
        expect(ready.transport).toBe("native");
        expect(ready.socketListenerStarted).toBe(false);
        expect(ready.socketPort).toBe(0);
        expect(portFree(ready.api)).toBe(true);
        expect(() => process.kill(ready.pid, 0)).toThrow();
      }
      if (mode.startsWith("qa-") || mode === "lock-busy") expect(existsSync(path.join(data, "agetor.sqlite"))).toBe(false);
      if (blocker) expect(portFree(blocker.port!)).toBe(false);
      evidence.push({ mode, launcherPid: result.pid, backendPid, bothPidsGone: true, launcherStatus: result.status, launcherSignal: result.signal, ready, credentials,
        sqlite: existsSync(path.join(data, "agetor.sqlite")), lockFree: lockFree(data),
        apiFree: ready ? portFree(ready.api) : null, exitHookCodes: existsSync(hooks) ? readFileSync(hooks, "utf8").trim().split("\n") : [],
        blockerPort: blocker?.port, blockerSurvived: blocker ? !portFree(blocker.port!) : null });
    } finally {
      held?.(); blocker?.stop(true);
      if (mode === "termination") writeFileSync(supervisor, originalSupervisor);
      if (mode === "qa-bad-mask") writeFileSync(mainFile, originalMain);
    }
    // Reuse the exact failed/crashed data directory and API port for restart.
    if (!clean.includes(mode)) {
      // Repair the intentionally omitted QA value, using the same paths.
      env.AGETOR_CODEX_DRIVER = "fake";
      await bundle(mode.startsWith("qa-") ? "qa-restart" : "restart");
      const restarted = await launch(mode + "-restart", env);
      expect(restarted.error).toBeUndefined(); expect(restarted.status, restarted.stderr).toBe(0);
      expect(restarted.stdout).toContain("READY "); expect(existsSync(coreCredsPath(data))).toBe(false);
      expect(lockFree(data)).toBe(true);
      evidence.push({ mode: mode + "-restart", status: restarted.status, lockFree: true, credentials: false });
    }
  }
  // Utils' non-native fallback must still emit exactly one real JS exit event.
  await bundle("fallback");
  const fallbackData = path.join(root, "fallback");
  const fallback = spawnSync(path.join(macos, "bun"), [path.join(appCode, "index.js")], { cwd: macos,
    env: environment(fallbackData), encoding: "utf8", timeout: 8000, killSignal: "SIGKILL" });
  writeFileSync(path.join(root, "evidence/fallback.log"), fallback.stdout + fallback.stderr);
  expect(fallback.error).toBeUndefined(); expect(fallback.status, fallback.stderr).toBe(0);
  expect(fallback.stdout.match(/FALLBACK_EXIT_CALLBACK/g)).toHaveLength(1);
  expect(existsSync(coreCredsPath(fallbackData))).toBe(false); expect(lockFree(fallbackData)).toBe(true);
  evidence.push({mode:"non-native-quit-fallback",status:fallback.status,exitHooks:1,credentials:false,lockFree:true});
  // Fault exactly our synthetic outer launcher after the API is live.
  // Supervisor observes reparenting and exits Bun without signalling anybody.
  const orphanData = path.join(root, "launcher-crash");
  const orphanLog = path.join(root, "evidence/launcher-crash.log");
  await bundle("launcher-crash");
  const child = Bun.spawn([path.join(macos, "launcher")], { cwd: macos, env: environment(orphanData), stdout: "pipe", stderr: "pipe" });
  let stdout = "";
  const output = (async () => {
    const reader = child.stdout.getReader();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      stdout += new TextDecoder().decode(value);
    }
  })();
  const errors = new Response(child.stderr).text();
  let backendPid = 0;
  try {
    const end = Date.now() + 5000;
    while (!stdout.includes("READY ") && Date.now() < end) await Bun.sleep(10);
    const ready = JSON.parse(stdout.split("\n").find(line => line.startsWith("READY "))!.slice(6));
    backendPid = ready.pid;
    expect(backendPid).not.toBe(child.pid);
    expect(signalFixture(child.pid, "launcher", orphanLog)).toBe(true);
    const launcherCode = await child.exited;
    expect(await gone(backendPid)).toBe(true);
    await output;
    const stderr = await errors;
    expect(stderr).toContain("native launcher owner exited");
    expect(stdout).toContain("RELEASE_ACK");
    expect(existsSync(coreCredsPath(orphanData))).toBe(false);
    expect(lockFree(orphanData)).toBe(true);
    expect(portFree(ready.api)).toBe(true);
    expect(ready.socketListenerStarted).toBe(false); expect(ready.socketPort).toBe(0);
    evidence.push({mode:"launcher-crash",launcherPid:child.pid,backendPid,launcherCode,backendCode:"UNOBSERVABLE after parent death",bothPidsGone:true,
      api:ready.api,socketListenerStarted:ready.socketListenerStarted,socketPort:ready.socketPort,apiFree:true,lockFree:true,credentials:false});
    await bundle("restart");
    const restarted = await launch("launcher-crash-restart", environment(orphanData));
    expect(restarted.status, restarted.stderr).toBe(0);
    expect(restarted.stdout).toContain("READY ");
    evidence.push({mode:"launcher-crash-restart",status:restarted.status,lockFree:lockFree(orphanData),credentials:existsSync(coreCredsPath(orphanData))});
  } finally {
    if (child.exitCode === null && child.signalCode === null) signalFixture(child.pid, "launcher", orphanLog);
    if (backendPid > 0 && !await gone(backendPid, 100)) {
      signalFixture(backendPid, "bun", orphanLog);
    }
    await child.exited;
    await output;
    appendFileSync(orphanLog, stdout + await errors);
  }
  writeFileSync(path.join(root, "evidence/results.json"), JSON.stringify(evidence, null, 2));
}, 120000);
