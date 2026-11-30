#!/usr/bin/env bun
/**
 * Risk-based test tiers (FO-TEST-STABILIZATION01 optimization).
 *
 * The suite is split by risk and cost so routine work does not pay for the
 * full 11k-test unit run plus the complete Playwright matrix. The selection
 * lives in `scripts/test-tiers.json`; every tier is a strict subset of the
 * full inventory, and the mandatory safety areas (Owner Trust, Emergency
 * Stop, permissions/containment, credentials, migrations/backup, provider
 * bindings, execution/cancellation, autonomy restrictions, kanban admission,
 * worktrees, pipelines, scheduler, Computer Use) are represented in smoke and
 * core before anything else is added.
 *
 * Usage:
 *   bun run test:smoke
 *   bun run test:core
 *   bun run test:regression
 *   bun run test:full
 *   bun scripts/test-tiers.ts <tier> [--unit-only|--e2e-only]
 *
 * Exit code is the first failing stage's exit code. `test:full` runs the whole
 * unit suite and the whole E2E suite exactly as the canonical commands do.
 *
 * Note: the E2E suite includes real macOS Seatbelt project-test approvals and
 * real tmux-backed runs. Those need a host shell (they cannot be exercised
 * from inside another sandbox); the CI/desktop canonical run is the reference.
 */
import { readFileSync, statSync } from "node:fs";
import path from "node:path";

type Tier = "smoke" | "core" | "regression" | "full";

interface TierEntry {
  unit: string[];
  e2e: string[];
  workers?: number;
}

const ROOT = path.resolve(import.meta.dir, "..");
const TIERS: Tier[] = ["smoke", "core", "regression", "full"];
const tier = process.argv[2] as Tier | undefined;
const flags = new Set(process.argv.slice(3));

if (!tier || !TIERS.includes(tier)) {
  console.error("usage: bun scripts/test-tiers.ts <smoke|core|regression|full> [--unit-only|--e2e-only]");
  process.exit(2);
}

const manifest = JSON.parse(readFileSync(path.join(ROOT, "scripts/test-tiers.json"), "utf8")) as Record<Tier, TierEntry>;
const entry = manifest[tier] ?? { unit: [], e2e: [] };
const unitOnly = flags.has("--unit-only");
const e2eOnly = flags.has("--e2e-only");

function run(label: string, command: string[], cwd = ROOT): number {
  console.log(`\n▶ ${label}\n  ${command.join(" ")}\n`);
  const result = Bun.spawnSync({ cmd: command, cwd, stdout: "inherit", stderr: "inherit", env: process.env });
  if (result.exitCode !== 0) console.error(`\n✘ ${label} failed (exit ${result.exitCode})\n`);
  return result.exitCode ?? 1;
}

// The tier manifest is a safety aid, not a substitute for the real files.
for (const file of [...entry.unit, ...entry.e2e]) {
  let size = 0;
  try {
    size = statSync(path.join(ROOT, file)).size;
  } catch {
    size = 0;
  }
  if (size === 0) {
    console.error(`tier manifest points at a missing/empty file: ${file}`);
    process.exit(2);
  }
}

const unitLabel = tier === "full" ? "unit suite (all)" : `unit tier "${tier}" (${entry.unit.length} files)`;
const e2eLabel = tier === "full" ? "E2E suite (all)" : `E2E tier "${tier}" (${entry.e2e.length} specs)`;

if (!e2eOnly) {
  const code = run(unitLabel, ["bun", "test", "--isolate", ...entry.unit]);
  if (code !== 0) process.exit(code);
}
if (!unitOnly) {
  const workers = entry.workers ?? (tier === "smoke" || tier === "core" ? 1 : 2);
  const code = run(e2eLabel, [
    "bun",
    "node_modules/@playwright/test/cli.js",
    "test",
    ...entry.e2e,
    `--workers=${workers}`,
    "--reporter=list",
  ]);
  if (code !== 0) process.exit(code);
}
console.log(`\n✓ ${tier} tier passed\n`);
