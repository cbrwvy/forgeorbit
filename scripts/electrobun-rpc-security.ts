import { createHash } from "node:crypto";

// v2 moves WebSocket ownership into the native core. Select its native-only
// transport before configureWebviewRuntime, with no compatibility fallback.
const pins = {
  config: "a94bd6264e02b642ec24fc4fe0c55a6b0d07a185bbadda48d64e0d1006bc0887",
  bridge: "43564d1770ad21fd5843bc1b54308330785714641c16dfd6ffdd215732fc485f",
  browser: "849b3c039fc24cd22bdd40845f8c37e0e73659735993e61a7f0a99e64e38469b",
};

function once(source: string, before: string, after: string) {
  if (source.split(before).length !== 2) throw new Error("NATIVE-003: ambiguous SDK patch");
  return source.replace(before, () => after);
}

export function patchElectrobunRpc(kind: keyof typeof pins, source: string) {
  if (createHash("sha256").update(source).digest("hex") !== pins[kind]) {
    throw new Error("NATIVE-003: unreviewed Electrobun " + kind);
  }
  if (kind === "config") {
    return source.slice(0, source.indexOf("let source: string;")) + `
  const transport = rpcTransportFromBuildConfig(JSON.parse(readFileSync(path, "utf8")));
  if (transport !== "native") throw new Error("FO-NATIVE003-RPC-V2: native IPC required");
  return transport;
}
`;
  }
  if (kind === "browser") {
    return source.slice(0, source.indexOf("initSocketToHost() {")) + `initSocketToHost() {
    if (window.__electrobunHostSocketPort || window.__electrobunRpcSocketPort) {
      throw new Error("FO-NATIVE003-VIEW-V2: unexpected socket transport");
    }
  }

  ` + source.slice(source.indexOf("queueLinuxHostSocketDispatch(decodedMessage:"));
  }
  // Use only the caller ID from the native callback. Never adopt a view from
  // a message, including a late message arriving after remove().
  source = once(source, "const transport = readRpcTransport();", 'if (readRpcTransport() !== "native") throw new Error("Unexpected transport");');
  source = once(source, 'setWebviewHostTransportEnabled(transport !== "native")', "setWebviewHostTransportEnabled(false)");
  source = once(source, "webview.rpcHandler?.(JSON.parse(message));", "dispatchNativePacket(webviewId, JSON.parse(message));");
  source = once(source, "webview.rpcHandler?.(msgJson);", "dispatchNativePacket(id, msgJson);");
  for (const variable of ["webviewId", "id"]) {
    const call = "BrowserView.ensureWrapped(" + variable + ")";
    const end = source.indexOf("dispatchNativePacket(" + variable + ",");
    const pos = source.lastIndexOf(call, end);
    if (pos < 0 || end - pos > 180) throw new Error("NATIVE-003: unreviewed host callback");
    source = source.slice(0, pos) + "BrowserView.getById(" + variable + ")" + source.slice(pos + call.length);
  }
  return source + `
function dispatchNativePacket(id: number, packet: unknown) {
  if (!Number.isSafeInteger(id) || id <= 0 || !packet || typeof packet !== "object" || Array.isArray(packet)) return;
  const target = BrowserView.getById(id);
  if (!target || target.id !== id || target.sandbox || !target.rpcHandler) return;
  if ("webviewId" in packet || "windowId" in packet || !("type" in packet) || !("id" in packet)) return;
  if (packet.type === "message") {
    if (typeof packet.id !== "string" || !packet.id) return;
  } else {
    if (typeof packet.id !== "number" || !Number.isSafeInteger(packet.id) || packet.id < 0) return;
    if (packet.type === "request") {
      if (!("method" in packet) || typeof packet.method !== "string" || !packet.method) return;
    } else if (packet.type !== "response" || !("success" in packet) || typeof packet.success !== "boolean") return;
  }
  target.rpcHandler(packet);
}
`;
}
