import { nativeQaRuntimeEnv } from "./native-qa-environment.ts";
import { enableNativeQa } from "./native-qa-state.ts";

declare const __FORGEORBIT_NATIVE_QA_ROOT__: string;
let stage = "launcher";
try {
  // Electrobun 2's launcher replaces these two values after the harness has
  // checked its environment. Consume them here, never in the input allowlist.
  const { ELECTROBUN_LAUNCHER_PID, ELECTROBUN_INSTALL_ROOT_NAME, ...input } = process.env;
  if (process.ppid <= 1 || ELECTROBUN_LAUNCHER_PID !== String(process.ppid)
    || ELECTROBUN_INSTALL_ROOT_NAME !== "dev") {
    throw new Error("Unexpected QA launcher or installation root");
  }
  stage = "umask";
  // Bun 1.4 workers can inspect the process-wide mask but cannot set it.
  // The guarded launcher must have set it before starting any worker.
  if (process.umask() !== 0o077) throw new Error("Unexpected QA file creation mask");
  stage = "environment";
  const env = nativeQaRuntimeEnv(__FORGEORBIT_NATIVE_QA_ROOT__, input);
  stage = "cleanup";
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, env);
  stage = "activation";
  enableNativeQa(__FORGEORBIT_NATIVE_QA_ROOT__);
} catch {
  // No environment values, DB imports or cleanup that can open an app.
  console.error("[forgeorbit] QA artifact refused launch without its isolated environment", stage);
  process.exit(1);
}
await import("./native-bootstrap.ts");
