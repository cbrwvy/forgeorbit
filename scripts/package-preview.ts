import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { sha256, verifyProvenance } from "./release-metadata.ts";

// Package an accepted public preview for manual publication. This script does
// not create tags, push commits, call a hosting API or publish anything.
const args = process.argv.slice(2);
function flag(name: string, fallback: string): string {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1]! : fallback;
}
if (!args.includes("--app") || !args.includes("--tag")) {
  throw new Error("Usage: bun scripts/package-preview.ts --app build/preview/ForgeOrbit.app --tag v1.0.3-preview.1 [--out build/preview-assets]");
}
if (process.platform !== "darwin" || process.arch !== "arm64") throw new Error("package-preview requires macOS Apple Silicon");
const app = path.resolve(flag("app", "build/preview/ForgeOrbit.app"));
const tag = flag("tag", "v1.0.3-preview.1");
const out = path.resolve(flag("out", "build/preview-assets"));
if (!/^v\d+\.\d+\.\d+-preview\.\d+$/.test(tag)) throw new Error("Expected a vX.Y.Z-preview.N tag");
const receipt = verifyProvenance(app, path.dirname(app));
const m = receipt.metadata;
if (!m.previewBuild || m.sourceDirty || m.localBuild || m.channel !== "dev" || m.identifier !== "app.forgeorbit") {
  throw new Error("Refusing to package: not a clean public preview build");
}
const prerelease = tag.slice(1), name = `ForgeOrbit-${prerelease}-macos-arm64.zip`;
if (prerelease !== `${m.productVersion}-preview.${prerelease.split("-preview.")[1]}`) throw new Error("Tag/version mismatch");
mkdirSync(out, { recursive: true });
const zip = path.join(out, name);
if (existsSync(zip)) rmSync(zip);
const ditto = spawnSync("/usr/bin/ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", app, zip], { encoding: "utf8" });
if (ditto.status !== 0) throw new Error("ZIP creation failed: " + ditto.stderr);
const zipSha = sha256(readFileSync(zip));
const extractedRoot = mkdtempSync("/private/tmp/fo-preview-zip-"), extracted = path.join(extractedRoot, "ForgeOrbit.app");
const expand = spawnSync("/usr/bin/ditto", ["-x", "-k", zip, extractedRoot], { encoding: "utf8" });
if (expand.status !== 0) throw new Error("ZIP extraction failed: " + expand.stderr);
for (const cmd of [["--verify", "--deep", "--strict", extracted], ["-dv", "--verbose=2", extracted]]) {
  const result = spawnSync("/usr/bin/codesign", cmd, { encoding: "utf8" });
  if (result.status !== 0) throw new Error("Extracted signature verification failed: " + result.stderr);
  if ((result.stderr + result.stdout).includes("Authority=Developer ID") || (result.stderr + result.stdout).includes("Authority=ForgeOrbit Local Owner")) {
    throw new Error("Preview artifact unexpectedly carries a personal or Developer ID identity");
  }
}
const accepted = verifyProvenance(extracted, path.dirname(app));
if (accepted.artifactManifestSHA256 !== receipt.artifactManifestSHA256) throw new Error("Extracted artifact manifest mismatch");
for (const name of ["forgeorbit-artifact-manifest.json", "forgeorbit-provenance.json"]) copyFileSync(path.join(path.dirname(app), name), path.join(out, name));
const zipBytes = readFileSync(zip);
writeFileSync(path.join(out, "SHA256SUMS.txt"), `${zipSha}  ${name}\n`);
writeFileSync(path.join(out, "BUILD-PROVENANCE.txt"), [
  "ForgeOrbit public preview build provenance",
  "",
  `Product version: ${m.productVersion}`,
  `Build number: ${m.buildNumber}`,
  `Tag: ${tag}`,
  `Source revision: ${m.sourceRevision}`,
  `Source tree SHA-256: ${m.sourceTreeSHA256}`,
  `Source dirty: ${m.sourceDirty}`,
  `Channel: ${m.channel}`,
  `Bundle identifier: ${m.identifier}`,
  `Platform/architecture: ${m.platform}/${m.arch}`,
  `Built at: ${m.builtAt}`,
  `Signing: ad-hoc (no Apple Developer ID, no personal Owner certificate)`,
  `Notarization: none`,
  `Artifact manifest SHA-256: ${receipt.artifactManifestSHA256}`,
  `ZIP: ${name}`,
  `ZIP bytes: ${zipBytes.length}`,
  `ZIP SHA-256: ${zipSha}`,
  "",
  "The build root was a shallow clone of the recorded revision. Untracked and",
  "modified working-tree inputs were excluded; sourceDirty is false.",
  "",
].join("\n"));
rmSync(extractedRoot, { recursive: true, force: true });
console.log(`[FO-PREVIEW02] packaged ${zip} (${zipBytes.length} bytes)`);
console.log(`[FO-PREVIEW02] sha256 ${zipSha}`);
