import { readFileSync } from "node:fs";
import path from "node:path";
import { verifiedSdkRoot } from "./electrobun-sdk.ts";
import type { BuildMetadata } from "../src/shared/release-version.ts";

// The entire authenticated core includes Updater, UpdaterClient, updaterNative,
// the release manifest, native implementation, launcher and patch helpers.
export function assertUpdaterContract(project: string) {
  const sdk = verifiedSdkRoot(project);
  console.log("[FO-VERSION01] Updater contract verified");
  return sdk;
}

export function verifyDistribution(contents: string, sdk: string, metadata: BuildMetadata) {
  const json = (name: string) => JSON.parse(readFileSync(path.join(contents, "Resources", name), "utf8"));
  const build = json("build.json"), version = json("version.json");
  const stable = metadata.channel === "stable";
  const authority = stable ? "direct" : "none";
  if (build.electrobunVersion !== "2.0.8" || build.mainProcess !== "bun" || build.runtimeVersions?.bun !== "1.4.4"
    || build.defaultRenderer !== "native" || JSON.stringify(build.availableRenderers) !== '["native"]'
    || build.runtime?.rpcTransport !== "native" || build.runtime?.exitOnLastWindowClosed !== false
    || build.buildEnvironment !== metadata.channel || version.channel !== metadata.channel || version.identifier !== metadata.identifier
    || version.version !== metadata.productVersion || version.updateAuthority !== authority || build.updateAuthority !== authority
    || version.baseUrl !== (stable ? "https://github.com/cbrwvy/forgeorbit/releases/latest/download" : "")) {
    throw new Error("Unexpected Electrobun runtime, renderer or updater metadata");
  }
  // Stable signing can change Mach-O bytes and is gated separately. Validate
  // all dev bytes before the local or preview ad-hoc seal.
  if (!stable) {
    for (const name of ["launcher", "bun", "libElectrobunCore.dylib", "libNativeWrapper.dylib", "libasar.dylib", "bspatch", "zig-zstd"]) {
      const input = path.join(sdk, name === "bun" ? "bun/bun-darwin-aarch64/bun" : "core/" + name);
      if (!readFileSync(input).equals(readFileSync(path.join(contents, "MacOS", name)))) {
        throw new Error("Unreviewed bundled SDK component: " + name);
      }
    }
  }
  for (const file of ["preload-full.js", "preload-sandboxed.js"]) {
    if (!readFileSync(path.join(sdk, "core", file)).equals(readFileSync(path.join(contents, "Resources", file)))) {
      throw new Error("Unexpected preload: " + file);
    }
  }
}
