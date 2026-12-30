import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { verifiedSdkRoot } from "./electrobun-sdk.ts";
import { verifyLocalStyles } from "./local-app.ts";
import { buildSources, verifyProvenance, verifySourceCopy } from "./release-metadata.ts";

type BuildMode =
  | { kind: "local"; isolatedStorage: boolean }
  | { kind: "qa-native"; runtime: string | null }
  | { kind: "preview" };

export function buildEnvironment(capsule: string, sdk: string, repository: string, mode: BuildMode): NodeJS.ProcessEnv {
  const home = path.join(capsule, "home");
  const env: NodeJS.ProcessEnv = {
    HOME: home, CFFIXED_USER_HOME: home, TMPDIR: path.join(capsule, "tmp"),
    PATH: `${path.join(capsule, "tools")}:/usr/bin:/bin:/usr/sbin:/sbin`, SHELL: "/bin/sh", LANG: "en_US.UTF-8",
    GIT_OPTIONAL_LOCKS: "0", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
    BUN_INSTALL_CACHE_DIR: path.join(capsule, "cache"), BUN_CONFIG_NO_INSTALL: "1",
    FORGEORBIT_SDK_ROOT: sdk,
  };
  if (mode.kind === "preview") return { ...env, FORGEORBIT_PREVIEW_BUILD: "1" };
  env.FORGEORBIT_BUILD_SOURCE_REPOSITORY = repository;
  if (mode.kind === "local") {
    env.FORGEORBIT_LOCAL_BUILD = "1";
    if (mode.isolatedStorage) env.FORGEORBIT_ISOLATED_NATIVE_STORAGE = "1";
  } else if (mode.runtime === null) {
    env.FORGEORBIT_QA_LIVE_IDENTITY = "1";
  } else {
    if (!mode.runtime) throw new Error("Missing isolated QA runtime");
    env.FORGEORBIT_NATIVE_QA_ROOT = mode.runtime;
  }
  return env;
}

type Run = (command: string[], cwd: string) => string;

/** Build in a fresh capsule. The export supplies the bytes and receives the
 * output. Only the original checkout supplies Git identity and file selection. */
export function stageNativeBuild(mode: BuildMode, beforeSecure?: (source: string, run: Run) => void) {
  if (process.platform !== "darwin" || process.arch !== "arm64") throw new Error(`build:${mode.kind} requires macOS Apple Silicon`);
  const project = realpathSync(process.cwd());
  const repository = realpathSync(process.env.FORGEORBIT_BUILD_SOURCE_REPOSITORY ?? project);
  if (mode.kind === "preview" && project !== repository) throw new Error("Preview requires the actual checkout");
  const sdk = verifiedSdkRoot(project);
  const capsule = mkdtempSync(path.join(realpathSync(tmpdir()), `fo-${mode.kind}-build-`));
  const source = path.join(capsule, "source"), logs = path.join(capsule, "evidence");
  for (const dir of ["home", "tmp", "cache", "tools", "evidence"]) mkdirSync(path.join(capsule, dir), { mode: 0o700 });
  const env = buildEnvironment(capsule, sdk, repository, mode);
  const run: Run = (command, cwd) => {
    const result = spawnSync(command[0]!, command.slice(1), { cwd, env, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    if (result.error || result.signal || result.status !== 0) {
      throw new Error(`${mode.kind} command failed: ${command[0]} (${result.signal ?? result.status})\n${result.error ?? ""}\n${result.stderr}`);
    }
    return result.stdout;
  };
  const git = run(["/usr/bin/xcrun", "--find", "git"], project).trim();
  symlinkSync(git, path.join(capsule, "tools/git"));
  symlinkSync(process.execPath, path.join(capsule, "tools/bun"));
  let inputs = buildSources(project, repository, env);
  if (mode.kind === "preview") {
    if (inputs.sourceDirty) throw new Error("Preview requires clean build inputs");
    run([git, "clone", "--quiet", "--depth", "1", "--single-branch", "--branch", "main", pathToFileURL(project).href, source], capsule);
    const cloned = buildSources(source, source, env);
    if (cloned.sourceDirty || cloned.sourceRevision !== inputs.sourceRevision) throw new Error("Preview clone differs from the reviewed revision");
    inputs = cloned;
  } else {
    mkdirSync(source, { mode: 0o700 });
    for (const entry of inputs.entries) {
      const original = path.join(project, entry.path), target = path.join(source, entry.path), stat = statSync(original);
      mkdirSync(path.dirname(target), { recursive: true });
      copyFileSync(original, target);
      chmodSync(target, entry.mode);
      utimesSync(target, stat.atime, stat.mtime);
    }
    verifySourceCopy(source, inputs.entries);
  }
  for (const folder of ["node_modules", "vendor"]) {
    const from = path.join(project, folder);
    if (!lstatSync(from).isDirectory()) throw new Error(`Prepare local ${folder} prerequisites first`);
    run(["/bin/cp", "-cRp", from, path.join(source, folder)], project);
  }
  for (const [name, ...args] of [
    // Recheck the copied npm distribution and generate only the capsule's devkit.
    ["sdk", "scripts/prepare-electrobun.ts"],
    ["vendor-tmux", "scripts/fetch-tmux.ts"],
    ["vendor-notifier", "scripts/build-notifier.ts"],
    ["vendor-disclaim", "scripts/build-disclaim.ts"],
    ["vendor-owner-trust", "scripts/build-owner-trust.ts"],
    ["vendor-native-computer", "scripts/build-native-computer.ts"],
    ["vendor-browser", "scripts/prepare-browser.ts"],
    ["vite", "node_modules/vite/bin/vite.js", "build"],
    ["secure", "scripts/build-native-secure.ts", "--env=dev"],
  ] as const) {
    if (name === "secure") {
      beforeSecure?.(source, run);
      verifyLocalStyles(path.join(source, "dist"));
    }
    console.log(`[build:${mode.kind}] building`, name);
    const stepEnv = name === "vendor-tmux" && process.env.FORGEORBIT_OFFLINE_TMUX !== undefined
      ? { ...env, FORGEORBIT_OFFLINE_TMUX: process.env.FORGEORBIT_OFFLINE_TMUX } : env;
    const result = spawnSync(process.execPath, ["--no-env-file", ...args], { cwd: source, env: stepEnv, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    const log = (result.stdout || "") + (result.stderr || "");
    writeFileSync(path.join(logs, name + ".log"), log);
    if (result.error || result.signal || result.status !== 0) {
      throw new Error(`${mode.kind} ${name} failed (${result.signal ?? result.status}): ${result.error ?? ""}\nEvidence: ${logs}\n${log.slice(-6000)}`);
    }
  }
  const built = path.join(source, "build/dev-macos-arm64");
  const appName = mode.kind === "qa-native" ? "ForgeOrbitQA-dev.app" : "ForgeOrbit.app";
  const builtApp = path.join(built, appName);
  const receipt = verifyProvenance(builtApp, built);
  if (receipt.metadata.sourceTreeSHA256 !== inputs.sourceTreeSHA256 || receipt.metadata.sourceRevision !== inputs.sourceRevision
    || receipt.metadata.sourceDirty !== inputs.sourceDirty) throw new Error("Package provenance differs from staged inputs");
  function copyPackage(output: string) {
    const app = path.join(output, appName);
    run(["/bin/cp", "-cRp", builtApp, app], project);
    for (const name of ["forgeorbit-artifact-manifest.json", "forgeorbit-provenance.json"]) {
      copyFileSync(path.join(built, name), path.join(output, name));
    }
    const copied = verifyProvenance(app, output);
    if (copied.artifactManifestSHA256 !== receipt.artifactManifestSHA256) throw new Error("Copied package differs from verified build");
    return app;
  }
  return { capsule, receipt, copyPackage };
}
