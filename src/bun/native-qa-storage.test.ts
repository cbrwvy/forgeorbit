import { afterEach, expect, test } from "bun:test";
import { constants, copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import {
  patchQaBrowserView, QA_IDENTIFIER, QA_PARTITION, verifyIsolatedStoragePackage,
  verifyQaStorageInputs, verifyQaStoragePackage,
} from "../../scripts/electrobun-qa-storage.ts";
import { verifiedSdkRoot } from "../../scripts/electrobun-sdk.ts";

const repo = path.resolve(import.meta.dir, "../..");
const core = path.join(verifiedSdkRoot(repo), "core");
const source = readFileSync(path.join(core, "api/sdks/main/core/BrowserView.ts"), "utf8");
const roots: string[] = [];
function fixture(name: string) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "fo-native005-" + name + "-")));
  roots.push(dir);
  return dir;
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test("QA build setup rejects version, FFI, native binary and view drift in an independent SDK capsule", () => {
  const root = fixture("pins");
  const files = [
    "native-devkit.json", "api/sdks/main/proc/native.ts", "api/sdks/main/core/BrowserWindow.ts",
    "api/sdks/main/core/BrowserView.ts", "libNativeWrapper.dylib", "libElectrobunCore.dylib",
  ];
  const copy = (file: string) => copyFileSync(path.join(core, file), path.join(root, file), constants.COPYFILE_FICLONE);
  for (const file of files) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    copy(file);
  }
  verifyQaStorageInputs(root);
  for (const file of files) {
    const drift = file === "native-devkit.json"
      ? readFileSync(path.join(root, file), "utf8").replace("2.0.8", "2.0.9")
      : "synthetic drift";
    writeFileSync(path.join(root, file), drift);
    expect(() => verifyQaStorageInputs(root)).toThrow("NATIVE-005: unreviewed SDK " + file);
    copy(file);
  }
  verifyQaStorageInputs(root);
});

test("QA constructor passes a non-persist partition to its first native creation, including explicit persistent overrides", async () => {
  const dir = fixture("view");
  writeFileSync(path.join(dir, "BrowserView.ts"), patchQaBrowserView(source));
  copyFileSync(path.join(core, "api/sdks/main/core/BrowserWindow.ts"), path.join(dir, "BrowserWindow.ts"));
  writeFileSync(path.join(dir, "entry.ts"), `
    import { BrowserView } from './BrowserView.ts';
    import { BrowserWindow } from './BrowserWindow.ts';
    const calls = globalThis.__qaCalls = [];
    for (const partition of [undefined, null, 'persist:default', 'persist:owner', 'another-ephemeral']) {
      const view = new BrowserView({partition});
      if (view.partition !== '${QA_PARTITION}' || view.renderer !== 'native') throw Error('wrong view');
    }
    const first = new BrowserWindow({frame:{x:0,y:0,width:800,height:600}});
    const second = new BrowserWindow({frame:{x:1,y:2,width:600,height:400}});
    if (first.id === second.id || calls[5].windowId !== first.id || calls[6].windowId !== second.id) throw Error('missing initial view');
    const nested = new BrowserView({windowId:second.id, hostWebviewId:second.webviewId, partition:'persist:owner'});
    if (calls[7].hostWebviewId !== second.webviewId) throw Error('missing nested view');
    nested.partition = 'persist:other';
    nested.renderer = 'cef';
    nested.init();
    try { new BrowserView({renderer:'cef'}); throw Error('CEF accepted'); }
    catch (e) { if (!String(e).includes('QA requires native WebKit')) throw e; }
    if (calls.length !== 9 || calls.some(x => x.partition !== '${QA_PARTITION}' || x.renderer !== 'native')) throw Error('wrong FFI creation');
    console.log('verified nine WebKit creations');
  `);
  const built = await Bun.build({ entrypoints: [path.join(dir, "entry.ts")], target: "bun", outdir: path.join(dir, "out"), plugins: [{
    name: "inert-native-dependencies", setup(build) {
      build.onResolve({ filter: /^\.\.\/|^\.\/(BuildConfig|Socket|WGPUView)$/ }, args => ({ path: args.path, namespace: "fixture" }));
      build.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ loader: "ts", contents: `
        let nextId = 0;
        export const ffi = {request:{
          setExitOnLastWindowClosed() {},
          createWindow() { return ++nextId; },
          createWebview(x) { globalThis.__qaCalls.push(x); return ++nextId; }
        }};
        export default {on() {}};
        export const WGPUView = {getAll:()=>[]};
        export const defineElectrobunRPC = () => ({setTransport() {}});
        export const BuildConfig = {getSync:()=>({defaultRenderer:'native'})};
        export const sendMessageToWebviewViaSocket=()=>{}, removeSocketForWebview=()=>{};
      ` }));
    },
  }] });
  expect(built.success, String(built.logs)).toBe(true);
  const run = spawnSync(process.execPath, ["--no-env-file", "--no-install", built.outputs[0]!.path], {
    env: { HOME: dir, TMPDIR: dir, PATH: "/usr/bin:/bin" }, encoding: "utf8", timeout: 5000,
  });
  expect(run.signal).toBeNull();
  expect(run.status, run.stdout + run.stderr).toBe(0);
  expect(run.stdout).toContain("verified nine WebKit creations");
  expect(() => patchQaBrowserView(source + "\n// drift")).toThrow("unreviewed");
});

test("QA packaging refuses production identity, registered schemes, missing transform and missing baked guard", () => {
  const contents = fixture("package");
  const resources = path.join(contents, "Resources");
  mkdirSync(path.join(resources, "app/bun"), { recursive: true });
  mkdirSync(path.join(contents, "MacOS"));
  const binaries = ["libNativeWrapper.dylib", "libElectrobunCore.dylib"];
  const storage = `FO-NATIVE005-QA-EPHEMERAL-V1; this.partition = "${QA_PARTITION}"; NATIVE-005: QA requires native WebKit;
    ffi.request.createWebview({renderer: "native", partition: "${QA_PARTITION}"});`;
  const valid = `${storage} ${JSON.stringify(contents)}; QA artifact refused launch without its isolated environment`;
  const plist = `<key>CFBundleIdentifier</key><string>${QA_IDENTIFIER}</string>`;
  const version = { name: "ForgeOrbitQA-dev", identifier: QA_IDENTIFIER, version: "1.0.3", channel: "dev", hash: "dev", baseUrl: "", updateAuthority: "none" };
  const build = {
    mainProcess: "bun", electrobunVersion: "2.0.8", runtimeVersions: { bun: "1.4.4" }, buildEnvironment: "dev",
    defaultRenderer: "native", availableRenderers: ["native"], updateAuthority: "none",
  };
  const setCode = (code: string) => writeFileSync(path.join(resources, "app/bun/index.js"), code);
  const setPlist = (text: string) => writeFileSync(path.join(contents, "Info.plist"), text);
  const setVersion = (value: unknown) => writeFileSync(path.join(resources, "version.json"), JSON.stringify(value));
  const setBuild = (value: unknown) => writeFileSync(path.join(resources, "build.json"), JSON.stringify(value));
  const reset = () => {
    for (const file of binaries) copyFileSync(path.join(core, file), path.join(contents, "MacOS", file), constants.COPYFILE_FICLONE);
    setPlist(plist);
    setVersion(version);
    setBuild(build);
    setCode(valid);
  };
  reset();
  verifyQaStoragePackage(contents, contents);
  for (const mutate of [
    () => setPlist(plist.replace(".qa", "")),
    () => setPlist(plist + "<key>CFBundleURLTypes</key>"),
    () => setVersion({ ...version, identifier: "app.forgeorbit" }),
    () => setVersion({ ...version, updateAuthority: "direct" }),
    () => setVersion({ ...version, channel: "stable" }),
    () => setVersion({ identifier: QA_IDENTIFIER }),
    () => setBuild({ ...build, availableRenderers: ["native", "cef"] }),
    () => setBuild({ ...build, runtimeVersions: { bun: "1.4.3" } }),
    () => setBuild({ ...build, mainProcess: "cottontail" }),
    () => setBuild({}),
    () => unlinkSync(path.join(resources, "version.json")),
    () => unlinkSync(path.join(resources, "build.json")),
    () => setCode(valid.replace("FO-NATIVE005-QA-EPHEMERAL-V1", "")),
    () => setCode(valid.replace("QA artifact refused launch without its isolated environment", "")),
    () => setCode(valid.replace(JSON.stringify(contents), '"/wrong-root"')),
    () => setCode(valid.replace('renderer: "native"', 'renderer: "cef"')),
    () => setCode(valid.replace(`partition: "${QA_PARTITION}"`, 'partition: "persist:default"')),
    () => setCode(valid + "this.partition = options.partition || null;"),
  ]) { reset(); mutate(); expect(() => verifyQaStoragePackage(contents, contents)).toThrow("NATIVE-005"); }
  for (const file of binaries) {
    reset();
    writeFileSync(path.join(contents, "MacOS", file), "synthetic substituted binary");
    expect(() => verifyQaStoragePackage(contents, contents)).toThrow("packaged native renderer");
  }
  reset();
  expect(() => verifyIsolatedStoragePackage(contents)).toThrow("identity");
  setPlist(plist.replace(".qa", ""));
  setVersion({ ...version, name: "ForgeOrbit-dev", identifier: "app.forgeorbit" });
  expect(() => verifyIsolatedStoragePackage(contents)).toThrow("QA bootstrap");
  setCode(storage);
  verifyIsolatedStoragePackage(contents);
});

function configFor(env: NodeJS.ProcessEnv) {
  const root = fixture("config");
  return spawnSync(process.execPath, ["--no-env-file", "--no-install", "-e", `
    const { default: c } = await import(${JSON.stringify(path.join(repo, "electrobun.config.ts"))});
    console.log(JSON.stringify({app:c.app, entry:c.build.bun.entrypoint, define:c.build.bun.define,
      main:c.build.mainProcess, runtime:c.runtime, authority:c.release.updateAuthority}));
  `], {
    env: { HOME: root, TMPDIR: root, PATH: "/usr/bin:/bin", ...env }, encoding: "utf8", timeout: 5000,
  });
}

test("ordinary and ephemeral configurations preserve their identities and select their own bootstraps", () => {
  const normal = configFor({});
  expect(normal.status, normal.stderr).toBe(0);
  const config = JSON.parse(normal.stdout);
  expect(config.app.name).toBe("ForgeOrbit");
  expect(config.app.identifier).toBe("app.forgeorbit");
  expect(config.app.urlSchemes).toEqual(["forgeorbit", "agetor"]);
  expect(config.entry).toBe("src/bun/native-bootstrap.ts");
  expect(config.main).toBe("bun");
  expect(config.authority).toBe("none");
  expect(config.runtime.rpcTransport).toBe("native");
  const root = fixture("root");
  const result = configFor({ FORGEORBIT_NATIVE_QA_ROOT: root });
  expect(result.status, result.stderr).toBe(0);
  const qa = JSON.parse(result.stdout);
  expect(qa.app.identifier).toBe(QA_IDENTIFIER);
  expect(qa.app.urlSchemes).toEqual([]);
  expect(qa.entry).toBe("src/bun/native-qa-bootstrap.ts");
  expect(qa.define.__FORGEORBIT_NATIVE_QA_ROOT__).toBe(JSON.stringify(root));
  expect(qa.main).toBe("bun");
  expect(qa.authority).toBe("none");
  for (const key of ["FORGEORBIT_LOCAL_BUILD", "FORGEORBIT_PREVIEW_BUILD"]) {
    const bundled = configFor({ [key]: "1" });
    expect(bundled.status, bundled.stderr).toBe(0);
    expect(JSON.parse(bundled.stdout).define.__FORGEORBIT_LOCAL_BUILD__).toBe("true");
  }
});

test("live QA identity keeps the QA bundle id and the real bootstrap", () => {
  // Inspect configuration data only. No build or launch uses the live identity.
  const live = configFor({ FORGEORBIT_QA_LIVE_IDENTITY: "1" });
  expect(live.status, live.stderr).toBe(0);
  const parsed = JSON.parse(live.stdout);
  expect(parsed.app.name).toBe("ForgeOrbitQA");
  expect(parsed.app.identifier).toBe(QA_IDENTIFIER);
  expect(parsed.app.urlSchemes).toEqual([]);
  expect(parsed.entry).toBe("src/bun/native-bootstrap.ts");
  expect(parsed.define.__FORGEORBIT_LOCAL_BUILD__).toBe("true");
  expect(parsed.define.__FORGEORBIT_NATIVE_QA_ROOT__).toBeUndefined();
  const both = configFor({ FORGEORBIT_QA_LIVE_IDENTITY: "1", FORGEORBIT_NATIVE_QA_ROOT: fixture("conflict") });
  expect(both.status).toBe(1);
  expect(both.stderr).toContain("cannot be combined");
});
