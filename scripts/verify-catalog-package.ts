/** Electrobun postBuild hook: inspect copied output before signing/wrapping. */
import path from "node:path";
import { readFileSync } from "node:fs";
import { CATALOG_RESOURCE_PATH } from "../src/bun/catalog/catalog-resources.ts";
import { catalogInventory, verifyCatalogPackage } from "../src/bun/catalog/catalog-package.ts";
import { verifyNativeRpcPackage } from "./native-rpc-build-acceptance.ts";
import { installLauncherLifecycle, verifyNativeLifecyclePackage } from "./electrobun-lifecycle.ts";
import { installBackupWorker, verifyBackupWorkerPackage } from "./backup-worker-package.ts";
import { installBundledBrowser, verifyBundledBrowserPackage } from "./bundled-browser-package.ts";
import { hookContents } from "./macos-bundle-metadata.ts";
import { hookMetadata } from "./release-metadata.ts";
import { verifyLocalStyles } from "./local-app.ts";

const contents = hookContents(hookMetadata(), "postBuild");
const resources = path.join(contents, "Resources");
const appCode = path.join(resources, "app");
const root = path.join(appCode, CATALOG_RESOURCE_PATH);
const source = path.resolve(import.meta.dir, "..", CATALOG_RESOURCE_PATH);
const result = verifyCatalogPackage(root);
for (const file of catalogInventory(source)) {
  if (!readFileSync(path.join(source, file)).equals(readFileSync(path.join(root, file)))) {
    throw new Error(`Catalog copy differs from source: ${file}`);
  }
}
console.log("[FO-PKG01] Built artifact catalog verified:", JSON.stringify(result));
if (process.env.FORGEORBIT_DEV_WATCH !== "1") verifyLocalStyles(path.join(appCode, "views/mainview"));
console.log("[FO-NATIVE003] package verified", JSON.stringify(verifyNativeRpcPackage(appCode)));
await installLauncherLifecycle(resources);
verifyNativeLifecyclePackage(appCode);
console.log("[FO-NATIVE004] package verified");
await installBackupWorker(resources);
verifyBackupWorkerPackage(appCode);
installBundledBrowser(appCode);
verifyBundledBrowserPackage(appCode);
console.log("[FO-BROWSER04] package verified");
if (process.env.FORGEORBIT_NATIVE_QA_ROOT) {
  const { verifyQaStoragePackage } = await import("./electrobun-qa-storage.ts");
  // Hutch writes version.json before postBuild, so require complete metadata here too.
  verifyQaStoragePackage(contents, process.env.FORGEORBIT_NATIVE_QA_ROOT);
  console.log("[FO-NATIVE005] QA storage package verified");
}
