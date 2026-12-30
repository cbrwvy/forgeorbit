import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";

export const QA_IDENTIFIER = "app.forgeorbit.qa";
export const QA_PARTITION = "fo-native005-qa-ephemeral";
const marker = "FO-NATIVE005-QA-EPHEMERAL-V1";
const viewPath = "api/sdks/main/core/BrowserView.ts";
// Extracted from the admitted Electrobun 2.0.8 macOS arm64 core archive.
// These are the window, nested view, FFI and WebKit boundaries. The SDK
// verifier separately authenticates the entire input tree before projection.
const binaries = {
  "libNativeWrapper.dylib": "8df80f6ee3c632c1c9b825efd6ded83f1228981c4d3e12da5791a98617ba460c",
  "libElectrobunCore.dylib": "3caa22e88fac8c50be8d4e92d24e44770dcbcf19a57de61408042e52e177b9df",
};
const pins = {
  "native-devkit.json": "5557dc04af0a398e9c329d141263c6a6e54fdeae23bd0619b12085b18e002c3b",
  "api/sdks/main/proc/native.ts": "43564d1770ad21fd5843bc1b54308330785714641c16dfd6ffdd215732fc485f",
  "api/sdks/main/core/BrowserWindow.ts": "a4e823565307bc9fae53aeefd76174c60e27bc274c903e2c4da374f500ad24b4",
  [viewPath]: "497dc210460c7e58edd2b3e8cc91db5e0c10d1e6c0da2b94d171faac9e1f04b4",
  ...binaries,
};
const hash = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");

function member(root: string, name: string): Buffer {
  const file = path.join(realpathSync(root), name);
  if (realpathSync(file) !== file || !lstatSync(file).isFile()) throw new Error(`NATIVE-005: unsafe ${name}`);
  return readFileSync(file);
}

export function verifyQaStorageInputs(core: string): void {
  if (process.platform !== "darwin" || process.arch !== "arm64") {
    throw new Error("NATIVE-005: QA storage requires macOS arm64");
  }
  for (const [file, digest] of Object.entries(pins)) {
    if (hash(member(core, file)) !== digest) throw new Error(`NATIVE-005: unreviewed SDK ${file}`);
  }
}

/** Only the ephemeral build's private devkit is transformed. BrowserWindow
 * and the nested webview tag handler both construct BrowserView. Pin the
 * partition again at createWebview so a mutable field cannot select the
 * native persist:default fallback. macOS caches a non-persistent store per
 * partition for the lifetime of the process (partition_data_store.h). */
export function patchQaBrowserView(source: string): string {
  if (hash(source) !== pins[viewPath]) throw new Error("NATIVE-005: unreviewed BrowserView source");
  const replacements = [
    ["this.partition = options.partition || null;", `if (options.renderer === "cef") throw new Error("NATIVE-005: QA requires native WebKit");
        this.partition = "${QA_PARTITION}";
        console.log("${marker}: non-persist partition selected before native view creation");`],
    ['this.renderer = options.renderer ?? defaultOptions.renderer ?? "native";', 'this.renderer = "native";'],
    ["renderer: this.renderer,", 'renderer: "native",'],
    ["partition: this.partition,", `partition: "${QA_PARTITION}",`],
  ] as const;
  for (const [before, after] of replacements) {
    if (source.split(before).length !== 2) throw new Error(`NATIVE-005: ambiguous BrowserView patch: ${before}`);
    source = source.replace(before, after);
  }
  return source;
}

function metadata(contents: string, name: string) {
  try {
    const value = JSON.parse(member(contents, "Resources/" + name).toString("utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
    return value;
  } catch {
    throw new Error(`NATIVE-005: missing or invalid ${name}`);
  }
}

function verifyStorage(contents: string, identifier: string) {
  const plist = member(contents, "Info.plist").toString("utf8");
  const identities = [...plist.matchAll(/<key>CFBundleIdentifier<\/key>\s*<string>([^<]*)<\/string>/g)];
  if (identities.length !== 1 || identities[0]![1] !== identifier ||
    (identifier === QA_IDENTIFIER && /<key>CFBundleURLTypes<\/key>/.test(plist))) {
    throw new Error("NATIVE-005: bundle identity or URL scheme isolation missing");
  }
  // Hutch writes both files before postBuild. No intermediate acceptance
  // with missing version metadata is necessary on this build path.
  const version = metadata(contents, "version.json");
  const build = metadata(contents, "build.json");
  if (version.identifier !== identifier || version.channel !== "dev" || version.hash !== "dev" ||
    version.updateAuthority !== "none" || version.baseUrl !== "" || version.managed !== undefined ||
    typeof version.version !== "string" || !version.version || typeof version.name !== "string" || !version.name ||
    build.mainProcess !== "bun" || build.electrobunVersion !== "2.0.8" || build.runtimeVersions?.bun !== "1.4.4" ||
    build.buildEnvironment !== "dev" || build.updateAuthority !== "none" || build.defaultRenderer !== "native" ||
    !Array.isArray(build.availableRenderers) || build.availableRenderers.length !== 1 || build.availableRenderers[0] !== "native") {
    throw new Error("NATIVE-005: inconsistent dev, updater, runtime or renderer metadata");
  }
  for (const [file, digest] of Object.entries(binaries)) {
    if (hash(member(contents, "MacOS/" + file)) !== digest) {
      throw new Error(`NATIVE-005: packaged native renderer differs from reviewed binary: ${file}`);
    }
  }
  const code = member(contents, "Resources/app/bun/index.js").toString("utf8");
  const calls = [...code.matchAll(/\.request\.createWebview\(\{([^}]+)\}/g)];
  if (!code.includes(marker) || !code.includes(`this.partition = "${QA_PARTITION}"`) ||
    !code.includes("NATIVE-005: QA requires native WebKit") || code.includes("this.partition = options.partition") ||
    calls.length !== 1 || !calls[0]![1]!.includes(`partition: "${QA_PARTITION}"`) ||
    !calls[0]![1]!.includes('renderer: "native"')) {
    throw new Error("NATIVE-005: non-persistent WebKit creation is missing or ambiguous");
  }
  return code;
}

export function verifyQaStoragePackage(contents: string, root: string): void {
  const code = verifyStorage(contents, QA_IDENTIFIER);
  if (!code.includes(JSON.stringify(realpathSync(root))) ||
    !code.includes("QA artifact refused launch without its isolated environment")) {
    throw new Error("NATIVE-005: baked QA bootstrap missing");
  }
}

/** The build-only isolated-storage option retains the production identity. */
export function verifyIsolatedStoragePackage(contents: string): void {
  const code = verifyStorage(contents, "app.forgeorbit");
  if (code.includes("__FORGEORBIT_NATIVE_QA_ROOT__") || code.includes("QA artifact refused launch without its isolated environment")) {
    throw new Error("NATIVE-ISOLATED: a QA bootstrap must not be present in a production-identity bundle");
  }
}
