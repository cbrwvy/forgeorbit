import { existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { QA_IDENTIFIER, QA_PARTITION } from "./electrobun-qa-storage.ts";
import { stageNativeBuild } from "./native-build-inputs.ts";
import { json } from "./release-metadata.ts";

export function qaStorageReceipt(runtime: string | null) {
  return runtime === null
    ? { qaMode: "live", qaRuntimeRoot: null, webkitPartition: null }
    : { qaMode: "ephemeral", qaRuntimeRoot: runtime, webkitPartition: QA_PARTITION };
}

if (import.meta.main) {
  if (process.platform !== "darwin" || process.arch !== "arm64") throw new Error("build:qa-native requires macOS Apple Silicon");
  const output = path.resolve(process.env.FORGEORBIT_QA_OUTPUT_ROOT || "build/qa-native");
  const live = process.env.FORGEORBIT_QA_LIVE_IDENTITY === "1";
  if (live && process.env.FORGEORBIT_NATIVE_QA_ROOT) throw new Error("Conflicting live and isolated QA settings");
  mkdirSync(output, { recursive: true, mode: 0o700 });
  // A retained QA package is bound to its original runtime path.
  for (const name of ["ForgeOrbitQA-dev.app", "qa-native-build.json", "forgeorbit-provenance.json", "forgeorbit-artifact-manifest.json"]) {
    if (existsSync(path.join(output, name))) throw new Error("QA output already contains a package. Choose a fresh FORGEORBIT_QA_OUTPUT_ROOT");
  }
  let runtime: string | null = null;
  if (!live) {
    const dir = path.join(output, "runtime");
    mkdirSync(dir, { mode: 0o700 });
    runtime = realpathSync(dir);
  }
  const { capsule, receipt, copyPackage } = stageNativeBuild({ kind: "qa-native", runtime });
  if (receipt.sdk.identifier !== QA_IDENTIFIER || receipt.sdk.name !== "ForgeOrbitQA-dev" || receipt.sdk.channel !== "dev") {
    throw new Error("Missing QA package identity");
  }
  const app = copyPackage(output);
  writeFileSync(path.join(output, "qa-native-build.json"), json({
    capsule, app, bundleIdentifier: QA_IDENTIFIER, ...qaStorageReceipt(runtime),
    artifactManifestSHA256: receipt.artifactManifestSHA256, signing: "unsigned-dev", publication: false,
  }));
  console.log("[FO-QA-NATIVE] QA package accepted", app, "runtime", runtime, receipt.artifactManifestSHA256);
}
