import { lstatSync, readdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { validateBuildMetadata, type BuildMetadata } from "../src/shared/release-version.ts";

/** Hutch omits the channel on the stable installer only. Keep the channel
 * prefix on the update archive, manifest and checksum. Preview uses a ZIP. */
export function renameStableDmg(artifacts: string, metadata: BuildMetadata) {
  const m = validateBuildMetadata(metadata);
  if (m.channel !== "stable" || m.platform !== "macos") throw new Error("Expected a stable macOS release");
  const from = `macos-${m.arch}-ForgeOrbit.dmg`, to = `ForgeOrbit-${m.arch}.dmg`;
  const dmgs = readdirSync(artifacts, { withFileTypes: true }).filter(entry => entry.name.toLowerCase().endsWith(".dmg"));
  if (!lstatSync(artifacts).isDirectory() || dmgs.length !== 1 || dmgs[0]?.name !== from || !dmgs[0].isFile()) {
    throw new Error("Missing or ambiguous stable DMG");
  }
  renameSync(join(artifacts, from), join(artifacts, to));
  console.log(`[rename-dmg] ${from} → ${to}`);
}
