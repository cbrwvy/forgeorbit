import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { json, sourcePaths, verifyProvenance } from "./release-metadata.ts";
import { verifyLocalStyles } from "./local-app.ts";

// Build an explicitly approved public preview from a clean committed revision.
// A shallow clone of HEAD is the build root, so the build cannot see untracked
// or modified working-tree files and captureBuild() can truthfully report
// sourceDirty:false. node_modules/vendor are local build prerequisites and are
// gitignored; they are copied in after the clone so no source claim depends on
// them. The Owner's installed app and build/local are never touched.
if (process.platform !== "darwin" || process.arch !== "arm64") throw new Error("build:preview requires macOS Apple Silicon");
const repo = process.cwd();
function run(command: string[], cwd: string, env?: NodeJS.ProcessEnv): string {
  const result = spawnSync(command[0]!, command.slice(1), { cwd, env, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (result.error || result.status !== 0) throw new Error(`Preview build command failed: ${command[0]}\n${result.error ?? ""}\n${result.stdout}\n${result.stderr}`);
  return result.stdout;
}
const git = run(["/usr/bin/xcrun", "--find", "git"], repo).trim();
const revision = run([git, "rev-parse", "HEAD"], repo).trim();
const dirty = run([git, "status", "--porcelain", "--untracked-files=all", "--", ...sourcePaths], repo).trim();
if (dirty) throw new Error(`Preview build requires clean build inputs:\n${dirty}`);

const capsule = mkdtempSync("/private/tmp/fo-preview-build-");
const source = path.join(capsule, "source"), home = path.join(capsule, "home"), tmp = path.join(capsule, "tmp"), tools = path.join(capsule, "tools");
for (const dir of [home, tmp, tools]) mkdirSync(dir, { mode: 0o700 });
run([git, "clone", "--quiet", "--depth", "1", "--single-branch", "--branch", "main", `file://${repo}`, source], capsule);
const cloned = run([git, "rev-parse", "HEAD"], source).trim();
if (cloned !== revision) throw new Error(`Preview clone is not the reviewed revision (${cloned} != ${revision})`);
if (run([git, "status", "--porcelain", "--untracked-files=all", "--", ...sourcePaths], source).trim()) throw new Error("Preview clone is unexpectedly dirty");
for (const folder of ["node_modules", "vendor"]) {
  if (!existsSync(path.join(repo, folder))) throw new Error(`Prepare local ${folder} prerequisites first`);
  run(["/bin/cp", "-cRp", path.join(repo, folder), path.join(source, folder)], repo);
}
/** The portable tmux build can leave absolute build-tree paths in DWARF.
 * Public bytes must not carry a maintainer's filesystem path, so strip debug
 * sections from shipped tmux Mach-O files that contain one and re-apply the
 * ad-hoc signature the vendor stamp already declares. */
function sanitizeVendoredTmux(): void {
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
}
// The build's own git lookups must stay offline and use the reviewed clone,
// not a parent checkout. HOME/TMPDIR are private to the capsule.
const clean: NodeJS.ProcessEnv = {
  HOME: home, TMPDIR: tmp, PATH: `${tools}:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin`,
  SHELL: "/bin/sh", LANG: "en_US.UTF-8", GIT_OPTIONAL_LOCKS: "0", FORGEORBIT_PREVIEW_BUILD: "1",
};
const logs = path.join(capsule, "evidence"); mkdirSync(logs, { mode: 0o700 });
for (const [name, args] of [
  ["vendor-tmux", ["scripts/fetch-tmux.ts"]],
  ["vendor-notifier", ["scripts/build-notifier.ts"]],
  ["vendor-disclaim", ["scripts/build-disclaim.ts"]],
  ["vendor-owner-trust", ["scripts/build-owner-trust.ts"]],
  ["vendor-native-computer", ["scripts/build-native-computer.ts"]],
  ["vendor-browser", ["scripts/prepare-browser.ts"]],
  ["vite", ["node_modules/vite/bin/vite.js", "build"]],
  ["secure", ["scripts/build-native-secure.ts", "--env=dev"]],
] as [string, string[]][]) {
  if (name === "secure") {
    // vendor-tmux runs after the early sanitize and may restore the portable
    // build output; sanitize again immediately before the SDK copies vendor/.
    sanitizeVendoredTmux();
    verifyLocalStyles(path.join(source, "dist"));
  }
  console.log("[FO-PREVIEW01] building", name);
  const result = spawnSync(process.execPath, ["--no-env-file", ...args], { cwd: source, env: clean, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const log = (result.stdout || "") + (result.stderr || ""); writeFileSync(path.join(logs, name + ".log"), log);
  if (result.status !== 0) throw new Error(`Preview ${name} failed; evidence: ${logs}\n${log.slice(-6000)}`);
}
const built = path.join(source, "build/dev-macos-arm64");
const receipt = verifyProvenance(path.join(built, "ForgeOrbit.app"), built);
if (!receipt.metadata.previewBuild || receipt.metadata.sourceDirty || receipt.metadata.sourceRevision !== revision) {
  throw new Error("Preview package did not carry clean source provenance");
}
if (receipt.metadata.localBuild || receipt.sdk.name !== "ForgeOrbit" || receipt.sdk.channel !== "dev" || receipt.sdk.hash !== "dev") {
  throw new Error("Missing public preview package identity");
}
const output = path.join(repo, "build/preview");
mkdirSync(path.dirname(output), { recursive: true });
if (existsSync(output)) renameSync(output, output + ".retained-" + Date.now());
mkdirSync(output, { mode: 0o700 });
run(["/bin/cp", "-cRp", path.join(built, "ForgeOrbit.app"), path.join(output, "ForgeOrbit.app")], repo, clean);
for (const name of ["forgeorbit-artifact-manifest.json", "forgeorbit-provenance.json"]) copyFileSync(path.join(built, name), path.join(output, name));
verifyProvenance(path.join(output, "ForgeOrbit.app"), output);
writeFileSync(path.join(output, "preview-build.json"), json({
  capsule,
  app: path.join(output, "ForgeOrbit.app"),
  artifactManifestSHA256: receipt.artifactManifestSHA256,
  signing: "ad-hoc",
  publication: false,
  preview: true,
}));
console.log("[FO-PREVIEW01] public preview accepted", path.join(output, "ForgeOrbit.app"), receipt.artifactManifestSHA256);
