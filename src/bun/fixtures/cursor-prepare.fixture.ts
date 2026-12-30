import { mock } from "bun:test";

// This process lives for one offline preparation. Only the expected identity
// changes. The install resolver, script hash and filesystem checks run normally.
const [entry, mode, root, protectedPath] = process.argv.slice(2);
if (!entry) throw new Error("Missing synthetic Cursor installation");
mock.module("../cursor-bundle-identity.ts", () => ({
  VERIFIED_CURSOR_SCRIPT: "05f26e814a541a425192e75cfc5d6f92ae939c2ac9b86c9bd52b0d069a94da2b",
}));
const { prepareCursorRuntime, checkCursorReadiness } = await import("../cursor-runtime-isolation.ts");
if (mode === "readiness") {
  const readiness = await checkCursorReadiness({ bin: entry });
  const { resolveInterviewIsolation } = await import("../interview-isolation.ts");
  const flags = await resolveInterviewIsolation({
    id: "cursor", kind: "cursor", label: "Cursor", home: null, bin: entry, env: {},
    isBuiltin: true, enabled: true,
  }, { noCache: true });
  console.log(JSON.stringify({ readiness, flags }));
} else {
  const result = prepareCursorRuntime({
    bin: "cursor-agent", which: name => name === "cursor-agent" ? entry : null,
    root: root || undefined, protectedPaths: protectedPath ? [protectedPath] : [], network: false,
  });
  console.log(JSON.stringify(result));
}
