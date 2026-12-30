// Stamps the fields Electrobun's Info.plist template leaves out.
// postBuild runs before the inner app is codesigned. postWrap runs after the
// self-extracting wrapper rewrites Info.plist from that same template and
// before the wrapper is codesigned. Patching later would invalidate the seal.
//
// LSMinimumSystemVersion is intentionally absent. Mach-O minos is recorded on
// each binary; a plist key would claim an OS we have not launched on.

import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { macBundleVersion, versionParts, type BuildMetadata } from "../src/shared/release-version.ts";
import { hookMetadata, json } from "./release-metadata.ts";

export const BUNDLE_COPYRIGHT = "© 2026 ForgeOrbit contributors";

function upsertKey(xml: string, key: string, value: string): string {
  const escaped = value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
  const pattern = new RegExp(`<key>${key}<\\/key>\\s*<string>[^<]*<\\/string>`);
  const replacement = `<key>${key}</key>\n    <string>${escaped}</string>`;
  if (pattern.test(xml)) return xml.replace(pattern, replacement);
  if (!xml.includes("</dict>")) throw new Error(`Info.plist has no dict to stamp ${key}`);
  return xml.replace(/<\/dict>\s*<\/plist>\s*$/, `    ${replacement}\n</dict>\n</plist>`);
}

export function patchBundleInfoPlist(xml: string, version: string, buildNumber: number): string {
  try { versionParts(version); } catch { throw new Error(`refusing non-semver bundle version "${version}"`); }
  let next = upsertKey(xml, "CFBundleShortVersionString", version);
  next = upsertKey(next, "CFBundleVersion", macBundleVersion(buildNumber));
  if (!next.includes("<key>CFBundleDisplayName</key>")) {
    const name = next.match(/<key>CFBundleName<\/key>\s*<string>[^<]*<\/string>/);
    if (name) {
      next = next.replace(
        /<\/dict>\s*<\/plist>\s*$/,
        `    ${name[0].replace("CFBundleName", "CFBundleDisplayName")}\n</dict>\n</plist>`,
      );
    }
  }
  next = upsertKey(next, "NSHumanReadableCopyright", BUNDLE_COPYRIGHT);
  if (next.includes("<key>LSMinimumSystemVersion</key>")) {
    throw new Error("Info.plist already declares LSMinimumSystemVersion; this hook does not own that key");
  }
  return next;
}

async function patchFile(plistPath: string, version: string, buildNumber: number): Promise<void> {
  const original = await readFile(plistPath, "utf8");
  const next = patchBundleInfoPlist(original, version, buildNumber);
  if (next !== original) await writeFile(plistPath, next);
  console.log(`[macos-bundle-metadata] ${path.relative(process.cwd(), plistPath)}`);
}

/** Hutch exposes the raw app name to both hooks. Only the output directory
 * and bundle name include the channel, and stable bundles omit the suffix. */
export function hookContents(metadata: BuildMetadata, hook: "postBuild" | "postWrap", env = process.env, project = process.cwd()): string {
  const { channel, platform, arch, identifier } = metadata;
  const name = identifier === "app.forgeorbit.qa" ? "ForgeOrbitQA" : "ForgeOrbit";
  const dir = path.join(project, "build", `${channel}-${platform}-${arch}`);
  if (env.ELECTROBUN_APP_NAME !== name || env.ELECTROBUN_BUILD_DIR !== dir) throw new Error("Unexpected Hutch package path or name");
  const app = path.join(dir, name + (channel === "stable" ? "" : "-dev") + (platform === "macos" ? ".app" : ""));
  const wrapper = env.ELECTROBUN_WRAPPER_BUNDLE_PATH;
  if (hook === "postWrap" ? channel !== "stable" || wrapper !== app : wrapper !== undefined) {
    throw new Error("Unexpected Hutch wrapper path or channel");
  }
  return platform === "macos" ? path.join(app, "Contents") : app;
}

async function stamp(hook: "postBuild" | "postWrap"): Promise<void> {
  const metadata = hookMetadata();
  const contents = hookContents(metadata, hook);
  if (metadata.platform === "macos") await patchFile(path.join(contents, "Info.plist"), metadata.productVersion, metadata.buildNumber);
  await writeFile(path.join(contents, "Resources/forgeorbit-build.json"), json(metadata));
}

export const patchHookBundles = () => stamp("postBuild");
// Hutch imports the hook module and awaits its default function.
export default function postWrap() { return stamp("postWrap"); }
