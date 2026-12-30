import { test, expect } from "bun:test";
import { cpSync, copyFileSync, mkdtempSync, mkdirSync, realpathSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { runHutch, verifiedSdkRoot } from "../../scripts/electrobun-sdk.ts";
import { acceptNativeRpcBuild, verifyNativeRpcPackage } from "../../scripts/native-rpc-build-acceptance.ts";
import { verifyNativeLifecyclePackage, installLauncherLifecycle, patchUtils } from "../../scripts/electrobun-lifecycle.ts";
import { patchElectrobunRpc } from "../../scripts/electrobun-rpc-security.ts";

const project = path.resolve(import.meta.dirname, "../..");

// Use a real, inert v2 package. The negative controls mutate one input or
// one member of this private package, never the admitted SDK or checkout.
test("native SDK builds and rejects all seven legacy drift/fallback modes", async () => {
  const sdk = verifiedSdkRoot(project);
  const dir = mkdtempSync(path.join(realpathSync(tmpdir()), "fo-sdk-build-"));
  function checked(mode: string) { console.log("[SDK mode]", mode); }
  try {
    for (const file of ["package.json", "bun.lock", "hutch.config.ts"]) copyFileSync(path.join(project, file), path.join(dir, file));
    mkdirSync(path.join(dir, "node_modules"));
    cpSync(path.join(project, "node_modules/electrobun"), path.join(dir, "node_modules/electrobun"), { recursive: true });
    const config = path.join(dir, "electrobun.config.ts");
    writeFileSync(config, `export default {
      app: {name:"ForgeOrbitTest",identifier:"app.forgeorbit.qa.build",version:"0.0.0"},
      build: {mainProcess:"bun",bun:{entrypoint:"entry.ts"},copy:{"view.js":"views/mainview/view.js"},
        mac:{bundleCEF:false,codesign:false,notarize:false}},
      scripts:{postBuild:"post.ts"},runtime:{rpcTransport:"native",exitOnLastWindowClosed:false},
      release:{updateAuthority:"none",generatePatch:false}
    }`);
    writeFileSync(path.join(dir, "post.ts"), `import {verifyNativeRpcPackage} from ${JSON.stringify(path.join(project,"scripts/native-rpc-build-acceptance.ts"))};
      verifyNativeRpcPackage(process.env.ELECTROBUN_BUILD_DIR + '/ForgeOrbitTest-dev.app/Contents/Resources/app');
      console.log("[FO-NATIVE003] package verified");`);
    writeFileSync(path.join(dir, "view.js"), "void 0;");
    writeFileSync(path.join(dir, "entry.ts"), 'import { BrowserWindow, Utils } from "electrobun/main"; console.log(BrowserWindow, Utils.quit);');
    const log = runHutch(dir, ["build", "--env=dev"], undefined, sdk);
    expect(log).not.toMatch(/downloading|using default config/i);
    const resources = path.join(dir, "build/dev-macos-arm64/ForgeOrbitTest-dev.app/Contents/Resources");
    const app = path.join(resources, "app");
    expect(acceptNativeRpcBuild(log, app).backend.file).toBe("bun/index.js");
    expect(() => acceptNativeRpcBuild(log, app, true)).toThrow("view transform missing");
    expect(() => acceptNativeRpcBuild(log.replace("[FO-NATIVE003] native IPC transform applied", ""), app)).toThrow("receipts missing");
    expect(() => verifyNativeLifecyclePackage(app)).toThrow("launcher integration missing");
    checked("missing-lifecycle");
    await installLauncherLifecycle(resources);
    verifyNativeLifecyclePackage(app);
    checked("valid");
    const file = path.join(app, "bun/index.js"), body = readFileSync(file, "utf8");
    writeFileSync(file, body.replaceAll("FO-NATIVE003-RPC-V2", "control"));
    expect(() => verifyNativeRpcPackage(app)).toThrow("packaged RPC transform missing");
    writeFileSync(file, body);
    checked("missing-transform");
    const launcher = path.join(resources, "main.js");
    writeFileSync(launcher, readFileSync(launcher, "utf8") + "\n");
    expect(() => verifyNativeLifecyclePackage(app)).toThrow("launcher integration missing or changed");
    checked("launcher-drift");
    const source = (name: string) => readFileSync(path.join(sdk, "core/api/sdks/main/core", name), "utf8");
    expect(() => patchUtils(source("Utils.ts") + "\n")).toThrow("NATIVE-004: unreviewed");
    checked("utils-drift");
    expect(() => patchElectrobunRpc("config", source("RpcTransportConfig.ts") + "\n")).toThrow("NATIVE-003: unreviewed");
    const projected = path.join(dir, ".hutch/devkit/api/sdks/main/core/RpcTransportConfig.ts");
    const original = readFileSync(projected, "utf8");
    writeFileSync(projected, original + "\n");
    expect(() => runHutch(dir, ["prepare"])).toThrow("Unreviewed projected devkit member: api/sdks/main/core/RpcTransportConfig.ts");
    writeFileSync(projected, original);
    checked("source-drift");
    // v1's bare binary resolver is no longer a supported path. Never allow a
    // damaged package to redirect dispatch to an ambient CLI.
    writeFileSync(path.join(dir, "node_modules/electrobun/bin/electrobun"), "legacy");
    expect(() => runHutch(dir, ["prepare"])).toThrow("Unreviewed SDK tree: electrobun");
    expect(() => acceptNativeRpcBuild("using default config\n" + log, app)).toThrow("fallback");
    checked("old-resolver");
    writeFileSync(path.join(dir, "hutch.config.ts"), "// @hutch cli=0.31.1\n");
    expect(() => runHutch(dir, ["prepare"])).toThrow("Unreviewed package, lock or Hutch version");
    checked("version-drift");
  } finally {
    rmSync(dir, {recursive:true,force:true});
  }
}, 30000);
