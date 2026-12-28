import { test } from "bun:test";
import { runIsolatedMissionSuite } from "../test-support/mission-file-isolation.ts";

test("Mission stop, policy authority and admission use an isolated profile", () => {
  runIsolatedMissionSuite(new URL("./mission-controls.suite.ts", import.meta.url), 120_000);
}, 120_000);
