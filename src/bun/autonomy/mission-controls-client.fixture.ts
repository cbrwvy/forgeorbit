// Separate SQLite connection and module state for contention/restart checks.
import { basename, join } from "node:path";
import { existsSync, writeFileSync } from "node:fs";
import type { AuthorizeInput } from "./policy-engine.ts";

const [root, ready] = process.argv.slice(2);
if (!root || !ready || !basename(root).startsWith("mission-controls-") ||
    process.env.HOME !== join(root, "home") || process.env.AGETOR_DATA_DIR !== join(root, "data") ||
    process.env.FORGEORBIT_DATA_DIR !== process.env.AGETOR_DATA_DIR ||
    !existsSync(join(root, "data", "agetor.sqlite")) ||
    process.env.AGETOR_CODEX_DRIVER !== "fake" || process.env.AGETOR_CLAUDE_DRIVER !== "fake") {
  throw new Error("The mission control client requires an isolated fixture.");
}
const engine = await import("./policy-engine.ts");
const { autonomyPolicyStore: store } = await import("./policy-store.ts");
const { missionScheduler: scheduler } = await import("../orchestration/mission-scheduler.ts");
const { recoverAutonomy } = await import("./coordinator.ts");
const { db } = await import("../db.ts");
// Restored QC and Done transitions enqueue workflow observers that still use SQLite.
process.once("exit", () => db.close());

writeFileSync(join(root, ready), "ready");
const request = JSON.parse(await Bun.stdin.text()) as { action: AuthorizeInput } | { reopen: true };
if ("action" in request) {
  const result = engine.authorizeAutonomyAction(request.action);
  if (result.launch) engine.consumeAutonomyReservation(result.reservationId!);
  console.log(JSON.stringify({ launch: result.launch, replayed: result.replayed, id: result.reservationId }));
} else {
  await recoverAutonomy();
  await scheduler.recoverOrchestrationMissions();
  console.log(JSON.stringify({ outstanding: store.readEmergency().outstanding }));
}
