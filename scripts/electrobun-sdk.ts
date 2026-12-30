import { patchUtils } from "./electrobun-lifecycle.ts";
import { patchQaBrowserView, verifyQaStorageInputs } from "./electrobun-qa-storage.ts";
import { patchElectrobunRpc } from "./electrobun-rpc-security.ts";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// Derived from the verified release archives, not from an installed CLI.
// See docs/electrobun.md for their independent distribution digests.
const trees = {
  core: "b6d4f38e6976e63f10cfe733a791d628bd1f107796de6fcd052e1504dd7e71d2",
  bun: "03dea151ca8637f5d0cfdc50eee51f7d1edc50802f0f3786edfcc822a9de52d4",
  hutch: "cf6afde65cbe87eefc789357fba91b66a34313d978bff311824a69bd6a7fda38",
};
const runtime = "bun/bun-darwin-aarch64/bun";
const bin = "hutch/hutch-v0.31.0-macos-arm64/bin";
const digest = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");

function directory(dir: string) {
  if (realpathSync(dir) !== dir || !lstatSync(dir).isDirectory()) throw new Error("Non-canonical SDK directory: " + dir);
}

function inventory(root: string) {
  directory(root);
  const files = new Map<string, string>();
  function visit(dir: string) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) visit(file);
      else if (entry.isFile()) files.set(path.relative(root, file), digest(file));
      else throw new Error("Unexpected SDK link or special file: " + file);
    }
  }
  visit(root);
  return files;
}

function verifyTree(dir: string, expected: string) {
  const files = inventory(dir);
  const hash = createHash("sha256");
  for (const name of [...files.keys()].sort()) hash.update(files.get(name) + "  " + name + "\n");
  if (hash.digest("hex") !== expected) throw new Error("Unreviewed SDK tree: " + path.basename(dir));
}

function verifyMachO(file: string) {
  const run = (cmd: string, args: string[]) => execFileSync(cmd, [...args, file], {
    encoding: "utf8", env: { PATH: "/usr/bin:/bin", LC_ALL: "C" }, stdio: ["ignore", "pipe", "pipe"],
  });
  if (!(lstatSync(file).mode & 0o111) || run("/usr/bin/lipo", ["-archs"]).trim() !== "arm64") {
    throw new Error("Expected executable arm64 input: " + file);
  }
  run("/usr/bin/codesign", ["--verify", "--strict", "--verbose=4"]);
}

export function verifiedSdkRoot(project: string, root = process.env.FORGEORBIT_SDK_ROOT): string {
  if (process.platform !== "darwin" || process.arch !== "arm64" || !root || !path.isAbsolute(root)) {
    throw new Error("Set FORGEORBIT_SDK_ROOT to the reviewed macOS arm64 Electrobun 2.0.8 SDK");
  }
  directory(root);
  const pkg = JSON.parse(readFileSync(path.join(project, "package.json"), "utf8"));
  if (pkg.devDependencies?.electrobun !== "2.0.8" || pkg.dependencies?.electrobun !== undefined ||
    digest(path.join(project, "hutch.config.ts")) !== "143399bb92c7b14bdbf88468dc2d6b8584570829979485d855ed8bbf5cb37328" ||
    digest(path.join(project, "bun.lock")) !== "652365f923c4514a89cb6de708ca2b55f2a4eebd8cc16057b78f277378f9bc4f") {
    throw new Error("Unreviewed package, lock or Hutch version selection");
  }
  verifyTree(path.join(project, "node_modules/electrobun"), "c2d08cfe2698494d185a4289a148871c18c31770adfdde4e8d651918ecb4ceb0");
  for (const [name, hash] of Object.entries(trees)) verifyTree(path.join(root, name), hash);
  for (const name of [runtime, bin + "/hutch", bin + "/hutch-engine"]) verifyMachO(path.join(root, name));
  for (const file of readdirSync(path.join(root, "core"), { withFileTypes: true })) {
    if (file.isFile() && !/\.(?:js|json)$/.test(file.name)) verifyMachO(path.join(root, "core", file.name));
  }
  return root;
}

export function verifiedRuntime(project: string) {
  return path.join(verifiedSdkRoot(project), runtime);
}

function verifyProjection(project: string, core: string) {
  const dir = path.join(project, ".hutch/devkit");
  const files = inventory(dir);
  const expected = new Map([
    [".complete", "ebd1881e7df9dc4baefc0a0248b49d7964c68bb9330902f838c77f2c2260c29b"],
    ["package.json", "faa82dca4565a47ba4142d7794f990ec15810acb75664059deb3ff49a4237a11"],
    ["tsconfig.json", "61c12ad071f4ee30fb62eb786b94fbbded7c7b1cd708be4734bd1d3ceac27841"],
    ["projection.json", "0165921996bead2f7979c0ee7f0c455bd5a83d5931c5479f1ed559e33f5bcf3e"],
  ]);
  for (const name of ["api", "go-sdk", "odin-sdk", "rust-sdk", "zig-sdk"]) {
    for (const [file, sha] of inventory(path.join(core, name))) expected.set(name + "/" + file, sha);
  }
  for (const [file, sha] of expected) {
    if (files.get(file) !== sha) throw new Error("Unreviewed projected devkit member: " + file);
  }
  if (files.size !== expected.size) throw new Error("Unexpected devkit members");
}

export function verifiedView(project: string) {
  const root = verifiedSdkRoot(project);
  const file = "api/browser/index.ts";
  const view = path.join(project, ".hutch/devkit", file);
  if (realpathSync(view) !== view || readFileSync(view, "utf8") !== patchElectrobunRpc("browser", readFileSync(path.join(root, "core", file), "utf8"))) {
    throw new Error("Unverified Electrobun view entry");
  }
  return view;
}

export function runHutch(project: string, args: string[], metadata?: string, sdk?: string): string {
  const root = verifiedSdkRoot(project, sdk);
  const area = mkdtempSync(path.join(realpathSync(tmpdir()), "fo-sdk-"));
  try {
    const core = path.join(area, "core");
    cpSync(path.join(root, "core"), core, { recursive: true, mode: constants.COPYFILE_FICLONE });
    verifyTree(core, trees.core);
    const receipts: string[] = [];
    function transform(name: string, update: (source: string) => string) {
      const file = path.join(core, "api", name);
      writeFileSync(file, update(readFileSync(file, "utf8")));
    }
    if (process.env.FORGEORBIT_NATIVE_QA_ROOT || process.env.FORGEORBIT_ISOLATED_NATIVE_STORAGE === "1") {
      verifyQaStorageInputs(core);
      transform("sdks/main/core/BrowserView.ts", patchQaBrowserView);
      receipts.push("[FO-NATIVE005] QA storage transform applied");
    }
    transform("sdks/main/core/Utils.ts", patchUtils);
    receipts.push("[FO-NATIVE004] Utils transform applied");
    transform("sdks/main/core/RpcTransportConfig.ts", s => patchElectrobunRpc("config", s));
    transform("sdks/main/proc/native.ts", s => patchElectrobunRpc("bridge", s));
    transform("browser/index.ts", s => patchElectrobunRpc("browser", s));
    receipts.push("[FO-NATIVE003] native IPC transform applied");
    const cache = path.join(project, ".hutch");
    if (existsSync(cache)) directory(cache);
    if (existsSync(path.join(cache, "devkit"))) verifyProjection(project, core);
    const home = path.join(area, "home"), hh = path.join(area, "hutch");
    const tools = path.join(hh, "toolchains/bun/1.4.4/macos-arm64");
    for (const dir of [home, tools, path.join(area, "tmp"), path.join(area, "cache")]) mkdirSync(dir, { recursive: true });
    const bun = path.join(root, runtime);
    const copy = path.join(tools, "bun");
    copyFileSync(bun, copy, constants.COPYFILE_FICLONE);
    if (digest(copy) !== digest(bun)) throw new Error("Staged runtime differs from SDK");
    verifyMachO(copy);
    writeFileSync(path.join(tools, ".hutch-toolchain"), "1.4.4\n");
    const env: NodeJS.ProcessEnv = {
      PATH: [path.dirname(bun), path.join(root, bin), "/usr/bin:/bin:/usr/sbin:/sbin"].join(":"),
      HOME: home, CFFIXED_USER_HOME: home, TMPDIR: path.join(area, "tmp") + "/", LANG: "en_US.UTF-8",
      SHELL: "/bin/sh", HUTCH_HOME: hh, HUTCH_RUNTIME: "bun", HUTCH_NO_UPDATE_CHECK: "1",
      HUTCH_DEFAULT_CLI: "0.31.0", HUTCH_DEFAULT_ELECTROBUN: "2.0.8", HUTCH_ELECTROBUN_DEVKIT_ROOT: core,
      ELECTROBUN_HUTCH_BINARY: path.join(root, bin, "hutch"), DASH_RELEASE_OFFLINE: "1",
      BUN_CONFIG_NO_INSTALL: "1", BUN_INSTALL_CACHE_DIR: path.join(area, "cache"), FORGEORBIT_SDK_ROOT: root,
    };
    if (metadata) env.FORGEORBIT_BUILD_METADATA = metadata;
    const keys = ["FORGEORBIT_NATIVE_QA_ROOT", "FORGEORBIT_QA_LIVE_IDENTITY", "FORGEORBIT_LOCAL_BUILD",
      "FORGEORBIT_ISOLATED_NATIVE_STORAGE", "FORGEORBIT_PREVIEW_BUILD", "FORGEORBIT_BUILD_SOURCE_REPOSITORY"];
    if (args[0] === "dev") {
      env.FORGEORBIT_DEV_WATCH = "1";
      keys.push("AGETOR_DATA_DIR", "AGETOR_API_PORT");
    }
    if (args.includes("--env=stable")) {
      env.FORGEORBIT_STABLE_BUILD = "1";
      keys.push("ELECTROBUN_DEVELOPER_ID", "ELECTROBUN_APPLEAPIKEY", "ELECTROBUN_APPLEAPIISSUER", "ELECTROBUN_APPLEAPIKEYPATH");
    }
    for (const k of keys) if (process.env[k]) env[k] = process.env[k];
    const wrapper = path.join(project, "node_modules/electrobun/bin/electrobun.cjs");
    const result = spawnSync(bun, ["--no-env-file", wrapper, ...args], {
      cwd: project, env, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: args[0] === "dev" ? "inherit" : "pipe",
    });
    const log = [...receipts, result.stdout, result.stderr].join("\n");
    console.log(log);
    if (result.error) throw result.error;
    if (result.signal || result.status !== 0 || /failed to load config|using default config/i.test(log)) {
      throw new Error("Hutch dispatch failed: " + (result.signal ?? result.status));
    }
    verifiedSdkRoot(project, root);
    verifyProjection(project, core);
    return log;
  } finally {
    rmSync(area, { recursive: true, force: true });
  }
}

export function prepareDevkit(project: string, root: string): void {
  runHutch(project, ["prepare", "--env=dev"], undefined, root);
}
