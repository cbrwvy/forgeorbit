import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { runInNewContext } from "node:vm";
import { patchElectrobunRpc } from "../../scripts/electrobun-rpc-security.ts";
import { verifiedSdkRoot, verifiedView } from "../../scripts/electrobun-sdk.ts";

const repo = path.resolve(import.meta.dirname, "../..");
const sdk = verifiedSdkRoot(repo);
const api = path.join(repo, ".hutch/devkit/api");
const files = { config: "sdks/main/core/RpcTransportConfig.ts", bridge: "sdks/main/proc/native.ts", browser: "browser/index.ts" };

for (const kind of ["config", "bridge", "browser"] as const) {
  test("transport projection matches reviewed source and rejects drift: " + kind, () => {
    const original = readFileSync(path.join(sdk, "core/api", files[kind]), "utf8");
    expect(readFileSync(path.join(api, files[kind]), "utf8")).toBe(patchElectrobunRpc(kind, original));
    expect(() => patchElectrobunRpc(kind, original + "\n")).toThrow("NATIVE-003: unreviewed");
  });
}

test("native IPC is selected before core configuration, including a launcher-style Worker", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "fo-ipc-"));
  const file = path.join(dir, "build.json");
  const entry = path.join(api, files.config);
  const { readRpcTransport } = await import(entry);
  try {
    expect(() => readRpcTransport(file)).toThrow();
    for (const input of ["{", "null", "[]", "{}", '{"runtime":{}}', '{"runtime":{"rpcTransport":"websocket"}}',
      '{"runtime":{"rpcTransport":"Native"}}', '{"runtime":{"rpcTransport":false}}']) {
      writeFileSync(file, input);
      expect(() => readRpcTransport(file)).toThrow();
    }
    writeFileSync(file, '{"runtime":{"rpcTransport":"native"}}');
    expect(readRpcTransport(file)).toBe("native");
    const bridge = readFileSync(path.join(api, files.bridge), "utf8");
    expect(bridge).toContain("setWebviewHostTransportEnabled(false)");
    expect(bridge.indexOf("setWebviewHostTransportEnabled(false)")).toBeLessThan(bridge.indexOf(".configureWebviewRuntime("));
    const worker = path.join(dir, "worker.ts");
    writeFileSync(worker, `import { readRpcTransport } from ${JSON.stringify(entry)};
      postMessage(readRpcTransport(${JSON.stringify(file)})); close();`);
    const w = new Worker(worker);
    try {
      const result = await new Promise((resolve, reject) => {
        w.onmessage = event => resolve(event.data);
        w.onerror = reject;
      });
      expect(result).toBe("native");
    } finally { w.terminate(); }
  } finally { rmSync(dir, {recursive:true, force:true}); }
});

test("native callbacks require an existing matching caller and reject malformed, redirected and late packets", () => {
  const native = readFileSync(path.join(api, files.bridge), "utf8");
  expect(native).toContain("dispatchNativePacket(webviewId, JSON.parse(message))");
  expect(native).toContain("dispatchNativePacket(id, msgJson)");
  const source = native.slice(native.indexOf("function dispatchNativePacket("));
  const packets: unknown[] = [];
  const owner = {id: 7, sandbox: false, rpcHandler: (p: unknown) => packets.push(p)};
  const views = new Map([[7, owner], [2, owner]]);
  const dispatch = runInNewContext(new Bun.Transpiler({loader:"ts"}).transformSync(source) + "\ndispatchNativePacket",
    { BrowserView: { getById: (id: number) => views.get(id) } });
  const request = {type:"request",id:1,method:"calculate",params:{n:41}};
  for (const id of [0, -1, 2, 9, 7.1, "7", null]) dispatch(id, request);
  for (const p of [null, [], "{}", {}, {type:"request"}, {...request, method:0}, {...request, webviewId:7},
    {...request,windowId:7}, {type:"response", id:1}, {type:"message",id:0}]) dispatch(7, p);
  owner.sandbox = true;
  dispatch(7, request);
  expect(packets).toEqual([]);
  owner.sandbox = false;
  dispatch(7, request);
  views.delete(7);
  dispatch(7, request);
  expect(packets).toEqual([request]);
});

test("real Electroview uses the native bridge and never opens a socket with stale or supplied handshake data", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "fo-view-"));
  try {
    const entry = path.join(dir, "view.ts");
    writeFileSync(entry, `import {Electroview} from ${JSON.stringify(verifiedView(repo))};
      new Electroview({rpc:{setTransport(t){globalThis.transport=t; t.registerHandler(p=>globalThis.reply=p)}}});`);
    const built = await Bun.build({entrypoints:[entry], target:"browser"});
    expect(built.success, built.logs.join("\n")).toBe(true);
    const body = await built.outputs[0]!.text();
    expect(body).not.toContain("/socket?webviewId=");
    const sent: string[] = [];
    let sockets = 0;
    class Socket { static CONNECTING = 0; static OPEN = 1; constructor() { sockets++; } }
    const win = { __electrobunWebviewId:7, __electrobun:{receiveMessageFromHost: (_p: unknown) => {}},
      __electrobunHostBridge:{postMessage:(text:string)=>sent.push(text)} };
    for (const port of [1, 50000, 65535]) {
      for (const field of ["__electrobunHostSocketPort", "__electrobunRpcSocketPort"]) {
        for (const token of [undefined, "invalid", "replayed"]) {
          expect(() => runInNewContext(body, {WebSocket:Socket, window:{...win,[field]:port,__electrobunHostSocketToken:token}}))
            .toThrow("unexpected socket transport");
        }
      }
    }
    const context: { window: typeof win; WebSocket: typeof Socket; transport?: {send(p: unknown):Promise<void>}; reply?: unknown } =
      { window:win, WebSocket:Socket };
    runInNewContext(body, context);
    const request = {type:"request",id:1,method:"calculate",params:{n:41}};
    await context.transport!.send(request);
    expect(sent).toEqual([JSON.stringify(request)]);
    const reply = {type:"response",id:1,success:true,payload:42};
    win.__electrobun.receiveMessageFromHost(reply);
    expect(context.reply).toEqual(reply);
    expect(sockets).toBe(0);
  } finally { rmSync(dir, {recursive:true,force:true}); }
});
