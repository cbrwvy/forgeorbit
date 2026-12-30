import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { qaStorageReceipt } from "./build-qa-native.ts";
import { buildEnvironment } from "./native-build-inputs.ts";
import { browserCacheCandidates } from "./prepare-browser.ts";
import { verifyBrainModelPackage } from "./prepare-brain-model.ts";
import { buildSources, json, sourcePaths } from "./release-metadata.ts";
import type { BuildMetadata } from "../src/shared/release-version.ts";

function fixture(run: (root: string) => void) {
  const root = mkdtempSync(path.join(realpathSync(tmpdir()), "fo-native-inputs-"));
  try { run(root); } finally { rmSync(root, { recursive: true, force: true }); }
}

test("the packaged embedding engine requires its transitive arm64 libraries", () => {
  fixture(root => {
    const model = "models/Xenova/paraphrase-multilingual-MiniLM-L12-v2";
    const onnx = "node_modules/onnxruntime-node/bin/napi-v3/darwin/arm64";
    const files = [
      `${model}/onnx/model_quantized.onnx`, `${model}/tokenizer.json`,
      "node_modules/@xenova/transformers/package.json",
      `${onnx}/onnxruntime_binding.node`, `${onnx}/libonnxruntime.1.14.0.dylib`,
      "node_modules/sharp/build/Release/sharp-darwin-arm64v8.node",
      "node_modules/sharp/vendor/8.14.5/darwin-arm64v8/lib/libvips-cpp.42.dylib",
    ].map(file => path.join(root, file));
    for (const file of files) {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, "fixture");
    }
    verifyBrainModelPackage(root);
    for (const file of files) {
      unlinkSync(file);
      expect(() => verifyBrainModelPackage(root)).toThrow(file);
      writeFileSync(file, "fixture");
    }
  });
});

test("native build capsules use explicit SDK, private home and mode-specific inputs", () => {
  const env = (mode: Parameters<typeof buildEnvironment>[3]) => buildEnvironment("/capsule", "/sdk", "/repo", mode);
  const local = env({ kind: "local", isolatedStorage: false });
  const isolated = env({ kind: "local", isolatedStorage: true });
  const qa = env({ kind: "qa-native", runtime: "/runtime" });
  const live = env({ kind: "qa-native", runtime: null });
  const preview = env({ kind: "preview" });
  for (const build of [local, isolated, qa, live, preview]) {
    expect(build.HOME).toBe("/capsule/home");
    expect(build.CFFIXED_USER_HOME).toBe(build.HOME);
    expect(build.TMPDIR).toBe("/capsule/tmp");
    expect(build.FORGEORBIT_SDK_ROOT).toBe("/sdk");
    expect(build.BUN_CONFIG_NO_INSTALL).toBe("1");
    expect(build.HUTCH_HOME).toBeUndefined();
    expect(build.ELECTROBUN_DEVELOPER_ID).toBeUndefined();
    expect(browserCacheCandidates({ ...build, FORGEORBIT_PLAYWRIGHT_CACHE: "/outside" }, "123")).toEqual([]);
  }
  expect(local.FORGEORBIT_LOCAL_BUILD).toBe("1");
  expect(local.FORGEORBIT_ISOLATED_NATIVE_STORAGE).toBeUndefined();
  expect(isolated.FORGEORBIT_ISOLATED_NATIVE_STORAGE).toBe("1");
  expect(qa.FORGEORBIT_BUILD_SOURCE_REPOSITORY).toBe("/repo");
  expect(qa.FORGEORBIT_NATIVE_QA_ROOT).toBe("/runtime");
  expect(qa.FORGEORBIT_QA_LIVE_IDENTITY).toBeUndefined();
  expect(live.FORGEORBIT_QA_LIVE_IDENTITY).toBe("1");
  expect(live.FORGEORBIT_NATIVE_QA_ROOT).toBeUndefined();
  expect(() => env({ kind: "qa-native", runtime: "" })).toThrow("Missing isolated QA runtime");
  expect(preview.FORGEORBIT_PREVIEW_BUILD).toBe("1");
  expect(preview.FORGEORBIT_BUILD_SOURCE_REPOSITORY).toBeUndefined();
  expect(preview.FORGEORBIT_LOCAL_BUILD).toBeUndefined();
  expect(browserCacheCandidates({ HOME: "/private-home", FORGEORBIT_PLAYWRIGHT_CACHE: "/cache" }, "123")[0]).toBe("/cache/chromium-123");
  expect(qaStorageReceipt(null)).toEqual({ qaMode: "live", qaRuntimeRoot: null, webkitPartition: null });
  expect(qaStorageReceipt("/runtime")).toEqual({
    qaMode: "ephemeral", qaRuntimeRoot: "/runtime", webkitPartition: "fo-native005-qa-ephemeral",
  });
});

test("plain exports must exactly match selected checkout inputs, including lock, config and SDK checks", () => fixture(root => {
  const repo = path.join(root, "repo"), copy = path.join(root, "copy");
  mkdirSync(path.join(repo, "scripts"), { recursive: true });
  const inputs = ["package.json", "bun.lock", "bunfig.toml", "hutch.config.ts", "electrobun.config.ts",
    "vite.config.ts", "postcss.config.js", "tailwind.config.js", "tsconfig.json", "scripts/electrobun-sdk.ts"];
  for (const file of inputs) {
    expect(sourcePaths).toContain(file.split("/")[0]!);
    writeFileSync(path.join(repo, file), file, { mode: 0o600 });
  }
  expect(sourcePaths).not.toContain(".hutch");
  cpSync(repo, copy, { recursive: true });
  // Simulate the index independently of the developer's checkout, including
  // one tracked file removed only in the working tree.
  writeFileSync(path.join(root, "git"), `#!/bin/sh
case "$1 $2" in
  'rev-parse --show-toplevel') pwd -P ;;
  'rev-parse HEAD') echo ${"a".repeat(40)} ;;
  'ls-files -co') printf '%s\\000' ${inputs.join(" ")} scripts/retired.ts ;;
  'ls-files --deleted') printf '%s\\000' scripts/retired.ts ;;
  'status --porcelain') echo ' D scripts/retired.ts' ;;
  *) exit 2 ;;
esac
`, { mode: 0o700 });
  const snapshot = () => buildSources(copy, repo, { PATH: root });
  const initial = snapshot();
  expect(initial.sourceDirty).toBe(true);
  expect(initial.sourceRevision).toBe("a".repeat(40));
  expect(initial.entries.map(entry => entry.path)).toEqual([...inputs].sort());
  for (const file of ["hutch.config.ts", "bun.lock", "scripts/electrobun-sdk.ts"]) {
    const target = path.join(copy, file);
    writeFileSync(target, "drift");
    expect(snapshot).toThrow("differs from checkout");
    writeFileSync(target, file);
    chmodSync(target, 0o700);
    expect(snapshot).toThrow("differs from checkout");
    chmodSync(target, 0o600);
  }
  const extra = path.join(copy, "scripts/extra.ts");
  writeFileSync(extra, "unlisted");
  expect(snapshot).toThrow("Unexpected build source");
  unlinkSync(extra);
  symlinkSync(path.join(repo, "scripts"), extra);
  expect(snapshot).toThrow("Unexpected build source");
  unlinkSync(extra);
  expect(snapshot().sourceTreeSHA256).toBe(initial.sourceTreeSHA256);
  unlinkSync(path.join(copy, "bun.lock"));
  expect(snapshot).toThrow();
}));

test("Hutch hooks stamp the channel-qualified inner app and await the stable wrapper export", () => fixture(root => {
  writeFileSync(path.join(root, "package.json"), json({ version: "1.0.2", forgeorbitBuildNumber: 4 }));
  const modulePath = JSON.stringify(path.join(import.meta.dir, "macos-bundle-metadata.ts"));
  for (const kind of ["qa", "local", "wrapper"] as const) {
    const name = kind === "qa" ? "ForgeOrbitQA" : "ForgeOrbit";
    const metadata: BuildMetadata = {
      schemaVersion: 1, productVersion: "1.0.2", buildNumber: 4, macBundleVersion: "1.0.3",
      sourceRevision: "a".repeat(40), sourceTreeSHA256: "b".repeat(64), sourceDirty: false,
      channel: kind === "wrapper" ? "stable" : "dev", identifier: kind === "qa" ? "app.forgeorbit.qa" : "app.forgeorbit",
      platform: "macos", arch: "arm64", builtAt: "2026-10-29T00:00:00Z",
      ...(kind === "local" ? { localBuild: true } : {}),
    };
    const dir = path.join(root, "build", metadata.channel + "-macos-arm64");
    const app = path.join(dir, name + (kind === "wrapper" ? "" : "-dev") + ".app");
    const contents = path.join(app, "Contents");
    mkdirSync(path.join(contents, "Resources"), { recursive: true });
    writeFileSync(path.join(contents, "Info.plist"), "<plist><dict><key>CFBundleName</key><string>" + name + "</string></dict></plist>");
    const env: NodeJS.ProcessEnv = {
      HOME: root, TMPDIR: root, PATH: "/usr/bin:/bin", BUN_CONFIG_NO_INSTALL: "1",
      FORGEORBIT_BUILD_METADATA: json(metadata), ELECTROBUN_BUILD_ENV: metadata.channel,
      ELECTROBUN_OS: "macos", ELECTROBUN_ARCH: "arm64", ELECTROBUN_APP_NAME: name, ELECTROBUN_BUILD_DIR: dir,
      ELECTROBUN_APP_VERSION: metadata.productVersion, ELECTROBUN_APP_IDENTIFIER: metadata.identifier,
    };
    if (kind === "wrapper") env.ELECTROBUN_WRAPPER_BUNDLE_PATH = app;
    if (kind === "local") env.FORGEORBIT_LOCAL_BUILD = "1";
    const entry = kind === "wrapper" ? "default" : "patchHookBundles";
    const run = (extra: NodeJS.ProcessEnv = {}) => spawnSync(process.execPath, ["--no-env-file", "-e",
      `const hook = await import(${modulePath}); await hook.${entry}();`], { cwd: root, env: { ...env, ...extra }, encoding: "utf8" });
    const result = run();
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(path.join(contents, "Resources/forgeorbit-build.json"), "utf8")).toBe(json(metadata));
    expect(readFileSync(path.join(contents, "Info.plist"), "utf8")).toContain("<string>1.0.3</string>");
    for (const [bad, message] of [
      [{ ELECTROBUN_APP_NAME: name + "-dev" }, "Unexpected Hutch package"],
      [{ ELECTROBUN_ARCH: "x64" }, "Conflicting build/config/hook metadata"],
      [{ ELECTROBUN_WRAPPER_BUNDLE_PATH: root }, "Unexpected Hutch wrapper"],
    ] as const) {
      const refused = run(bad);
      expect(refused.signal).toBeNull();
      expect(refused.status).toBe(1);
      expect(refused.stderr).toContain(message);
    }
  }
}));
