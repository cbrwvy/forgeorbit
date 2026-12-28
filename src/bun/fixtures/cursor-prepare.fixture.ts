import { mock } from "bun:test";

// This process lives for one offline preparation. Only the expected identity
// changes. The install resolver, script hash and filesystem checks run normally.
const [entry, root] = process.argv.slice(2);
if (!entry) throw new Error("Missing synthetic Cursor installation");
mock.module("../cursor-bundle-identity.ts", () => ({
  VERIFIED_CURSOR_SCRIPT: "cca2b450acd56c1c60b991577fec5a8c5091125e9daa19456cff9544ce559a29",
}));
const { prepareCursorRuntime } = await import("../cursor-runtime-isolation.ts");
const result = prepareCursorRuntime({
  bin: "cursor-agent", which: name => name === "cursor-agent" ? entry : null,
  root, protectedPaths: [], network: false,
});
console.log(JSON.stringify(result));
