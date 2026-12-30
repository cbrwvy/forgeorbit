import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { stageNativeBuild } from "./native-build-inputs.ts";
import { json } from "./release-metadata.ts";

// The non-persistent WebKit variant is a QA artifact, never the installable package.
const isolatedStorage = process.argv.includes("--isolated-storage");
const { capsule, receipt, copyPackage } = stageNativeBuild({ kind: "local", isolatedStorage });
if (!receipt.metadata.localBuild || receipt.sdk.name !== "ForgeOrbit") throw new Error("Missing personal package identity");
const output = path.resolve(isolatedStorage ? "build/local-isolated" : "build/local");
mkdirSync(path.dirname(output), { recursive: true });
if (existsSync(output)) renameSync(output, output + ".retained-" + Date.now());
mkdirSync(output, { mode: 0o700 });
const app = copyPackage(output);
writeFileSync(path.join(output, "local-build.json"), json({
  capsule, app, artifactManifestSHA256: receipt.artifactManifestSHA256,
  signing: "ad-hoc", publication: false, isolatedStorage,
}));
console.log("[FO-LOCAL01] local package accepted", app, receipt.artifactManifestSHA256);
