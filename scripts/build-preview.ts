import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { stageNativeBuild } from "./native-build-inputs.ts";
import { json } from "./release-metadata.ts";

// Only a clean local clone of the reviewed main revision can produce a preview.
const { capsule, receipt, copyPackage } = stageNativeBuild({ kind: "preview" }, (source, run) => {
  // Strip local paths from portable tmux DWARF after vendor preparation and
  // restore its ad-hoc seal before the SDK copies the files into the bundle.
  const dir = path.join(source, "vendor/tmux/arm64");
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir).sort()) {
    const file = path.join(dir, name);
    if (!lstatSync(file).isFile()) continue;
    if (!run(["/usr/bin/file", "-b", file], source).includes("Mach-O")) continue;
    if (!readFileSync(file).includes("/Users/")) continue;
    run(["/usr/bin/strip", "-S", file], source);
    run(["/usr/bin/codesign", "--force", "--sign", "-", file], source);
    console.log("[FO-PREVIEW01] stripped local build paths from", name);
  }
});
if (!receipt.metadata.previewBuild || receipt.metadata.sourceDirty) {
  throw new Error("Preview package did not carry clean source provenance");
}
if (receipt.metadata.localBuild || receipt.sdk.name !== "ForgeOrbit" || receipt.sdk.channel !== "dev" || receipt.sdk.hash !== "dev") {
  throw new Error("Missing public preview package identity");
}
const output = path.resolve("build/preview");
mkdirSync(path.dirname(output), { recursive: true });
if (existsSync(output)) renameSync(output, output + ".retained-" + Date.now());
mkdirSync(output, { mode: 0o700 });
const app = copyPackage(output);
writeFileSync(path.join(output, "preview-build.json"), json({
  capsule, app, artifactManifestSHA256: receipt.artifactManifestSHA256,
  signing: "ad-hoc", publication: false, preview: true,
}));
console.log("[FO-PREVIEW01] public preview accepted", app, receipt.artifactManifestSHA256);
