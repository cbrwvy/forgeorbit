import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

function jsFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) throw new Error("NATIVE-003: unexpected package link");
    return entry.isDirectory() ? jsFiles(file) : entry.isFile() && file.endsWith(".js") ? [file] : [];
  });
}

export function verifyNativeRpcPackage(appCode: string, requireViewTransform = false) {
  const config = JSON.parse(readFileSync(path.resolve(appCode, "../build.json"), "utf8"));
  if (config.runtime?.rpcTransport !== "native") throw new Error("NATIVE-003: native IPC required");
  const backend = path.join(appCode, "bun/index.js");
  const files = jsFiles(path.join(appCode, "bun"));
  const patched = files.filter(file => readFileSync(file, "utf8").includes("FO-NATIVE003-RPC-V2"));
  if (patched.length !== 1 || patched[0] !== backend) throw new Error("NATIVE-003: packaged RPC transform missing/ambiguous");
  const code = readFileSync(backend, "utf8");
  if (!/setWebviewHostTransportEnabled\(false\)/.test(code) || !code.includes("dispatchNativePacket")
    || !code.includes("native IPC required") || !code.includes("rpcHandler")) {
    throw new Error("NATIVE-003: packaged RPC security implementation incomplete");
  }
  const clients = jsFiles(path.join(appCode, "views")).filter(file => {
    const client = readFileSync(file, "utf8");
    if (client.includes("electrobun-rpc.") || client.includes("/socket?webviewId=")) {
      throw new Error("NATIVE-003: unreviewed socket client");
    }
    return client.includes("FO-NATIVE003-VIEW-V2");
  });
  if (requireViewTransform && !clients.length) throw new Error("NATIVE-003: packaged view transform missing");
  const receipt = (file: string) => ({ file: path.relative(appCode, file), sha256: createHash("sha256").update(readFileSync(file)).digest("hex") });
  return { backend: receipt(backend), clients: clients.map(receipt) };
}

export function acceptNativeRpcBuild(log: string, appCode: string, requireViewTransform = false) {
  if (/failed to load config|using default config/i.test(log)) throw new Error("NATIVE-003: config fallback build rejected");
  if (!log.includes("[FO-NATIVE003] native IPC transform applied") || !log.includes("[FO-NATIVE003] package verified")) {
    throw new Error("NATIVE-003: build security receipts missing");
  }
  return verifyNativeRpcPackage(appCode, requireViewTransform);
}
