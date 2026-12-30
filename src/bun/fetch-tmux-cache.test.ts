import { expect, test } from "bun:test";
import { chmodSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { isMachO64, offlineTmuxRequested, verifyOfflineTmux } from "../../scripts/fetch-tmux.ts";

test("vendored tmux cache rejects a shell stub and accepts Mach-O 64 magic", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "fo-fetch-tmux-"));
  const stub = path.join(dir, "tmux");
  writeFileSync(stub, "#!/bin/sh\necho 99.0.0-fake\n");
  expect(isMachO64(stub)).toBe(false);
  const macho = path.join(dir, "real");
  writeFileSync(macho, Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0, 0, 0, 0]));
  expect(isMachO64(macho)).toBe(true);
  expect(isMachO64(path.join(dir, "missing"))).toBe(false);
});

test("offline tmux is opt-in for local and isolated QA capsules only", () => {
  const input = { FORGEORBIT_OFFLINE_TMUX: "1", FORGEORBIT_SDK_ROOT: "/sdk", FORGEORBIT_BUILD_SOURCE_REPOSITORY: "/repo" };
  const local = { ...input, FORGEORBIT_LOCAL_BUILD: "1" };
  const qa = { ...input, FORGEORBIT_NATIVE_QA_ROOT: "/runtime" };
  expect(offlineTmuxRequested({})).toBe(false);
  expect(offlineTmuxRequested(local)).toBe(true);
  expect(offlineTmuxRequested(qa)).toBe(true);
  for (const invalid of [input, { ...local, ...qa }, { ...qa, FORGEORBIT_QA_LIVE_IDENTITY: "1" },
    { ...local, FORGEORBIT_PREVIEW_BUILD: "1" }, { ...local, FORGEORBIT_STABLE_BUILD: "1" },
    { ...local, ELECTROBUN_DEVELOPER_ID: "inert" }, { ...qa, FORGEORBIT_OFFLINE_TMUX: "unknown" }]) {
    expect(() => offlineTmuxRequested(invalid)).toThrow("Offline tmux requires");
  }
});

test("offline tmux refuses missing closure, wrong identity, changed bytes and permissions before inspection", async () => {
  const dir = mkdtempSync(path.join(realpathSync(tmpdir()), "fo-offline-tmux-"));
  try {
    await expect(verifyOfflineTmux(dir)).rejects.toThrow("inventory");
    for (const name of ["tmux", "libevent_core-2.1.7.dylib", "libjemalloc.2.dylib", "libncursesw.6.dylib", "libutf8proc.3.dylib", ".deploy-target", ".signed-by"]) {
      const file = path.join(dir, name);
      writeFileSync(file, name === ".deploy-target" ? "14.0\n" : "inert\n");
      chmodSync(file, name === "tmux" ? 0o755 : 0o644);
    }
    await expect(verifyOfflineTmux(dir)).rejects.toThrow("stamp: .signed-by");
    writeFileSync(path.join(dir, ".signed-by"), "adhoc\n");
    await expect(verifyOfflineTmux(dir)).rejects.toThrow("Unreviewed offline tmux bytes");
    chmodSync(path.join(dir, "libevent_core-2.1.7.dylib"), 0o755);
    await expect(verifyOfflineTmux(dir)).rejects.toThrow("file or mode");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
