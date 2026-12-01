# Test tiers — risk-based validation

ForgeOrbit's test inventory is deliberately large because it guards security,
data integrity and process lifecycles. Running all of it on every change is
wasteful, so validation is split into four tiers. The selection lives in
[`scripts/test-tiers.json`](../scripts/test-tiers.json); the runner is
[`scripts/test-tiers.ts`](../scripts/test-tiers.ts).

| Command | Unit/integration | E2E | Target |
| --- | --- | --- | --- |
| `bun run test:smoke` | 15 files · 195 tests | 2 specs · 7 tests | 1–2 min |
| `bun run test:core` | 27 files · 447 tests | 6 specs · 24 tests | 3–5 min |
| `bun run test:regression` | 118 entries (114 files · 1,613 tests) | 16 specs · 130 tests | 10–15 min |
| `bun run test:full` | 765 files · 11,694 tests | 181 specs · 785 tests | ≤45 min where feasible |

Counts are from the green full unit run (11,691 pass / 3 skip / 0 fail, plus targeted unit regression coverage for subsequent fixes) and the complete E2E inventory (181 specs · 785 tests, verified via `playwright test --list`). `test:full` runs
the whole canonical commands; the other tiers are strict subsets.

Measured on Apple Silicon macOS (host shell, `--workers=2`, with native Seatbelt `e2e/project-permissions.spec.ts` isolated at `--workers=1`): see “Measured results” below.

## Which tier for which change

- **Documentation only** — relevant static checks (`bun scripts/audit-i18n.ts`
  when copy changes, `git diff --check`). No tier.
- **Small change** (one component, one pure function, a selector/copy fix):
  targeted tests for the touched area + `test:smoke`.
- **Feature change**: targeted tests + `test:core`.
- **Major change** (migrations, orchestration, provider runtime, security
  boundaries, broad refactors): targeted tests + `test:regression`.
- **Release candidate / pre-push acceptance**: `test:full` once.
- **Security-sensitive change**: the *complete* relevant security regression
  coverage even if it exceeds the tier's budget — Owner Trust, Emergency Stop,
  permissions/containment, credentials, DB migration/backup, provider
  bindings, execution cancellation.

Rules: never use skip/todo/exclusions/weakened assertions/retries to hide a
failure; remove a test only when its contract was intentionally retired and
record why; reuse valid evidence for unchanged code; do not loop the full
suite. The E2E tiers need a host shell for the real macOS Seatbelt
project-test approvals and tmux-backed runs.

## Mandatory coverage matrix

Every area below is present in `test:smoke` or `test:core` (so it is also in
`test:regression` and `test:full`).

| Area | Unit/integration anchors | E2E anchors |
| --- | --- | --- |
| Owner Trust / authorization | `src/bun/owner-trust/owner-trust.test.ts`, `trust-boundary.test.ts`, `supervised-launch.test.ts` | `e2e/owner-trust-approval.spec.ts` |
| Emergency Stop | `src/mainview/lib/emergency-stop.test.ts`, `src/bun/run-stop-*.test.ts` | `e2e/emergency-stop.spec.ts`, `e2e/run-stop.spec.ts` |
| Security / permission boundaries | `src/bun/project-permissions.test.ts`, `src/bun/provider-runtime/containment.test.ts` | `e2e/project-permissions.spec.ts`, `e2e/provider-refusal-flow.spec.ts` |
| Agent containment / project isolation | `src/bun/containment.test.ts`, `src/bun/*isolation*` | `e2e/project-workspace.spec.ts`, `e2e/test-isolation.spec.ts` |
| Credentials / secret protection | `src/bun/server-auth.test.ts`, `claude-auth*`, `credential-*` | `e2e/accounts-dashboard.spec.ts`, `e2e/deepseek-installation.spec.ts` |
| DB integrity / migrations | `src/bun/*migration*.test.ts`, `src/bun/db-*.test.ts`, `src/bun/custom-harness-migration.test.ts` | `e2e/archived-history-retention.spec.ts`, `e2e/bundle-export-import.spec.ts` |
| Backup / restoration | `src/bun/backup-core.test.ts`, `backup-restore.test.ts`, `backup-manager.test.ts` | `e2e/bundle-export-import.spec.ts` |
| Provider bindings / auth | `src/bun/multiaccount02.test.ts`, `src/bun/claude-profiles*`, `src/bun/harnesses.test.ts` | `e2e/agent-profiles-api.spec.ts`, `e2e/codex-source.spec.ts` |
| Agent execution / cancellation | `src/bun/orchestrator-spawn-budget.test.ts`, `src/bun/run-stop-*.test.ts`, `src/bun/claude-bounded-batch.test.ts` | `e2e/employee-execution.spec.ts`, `e2e/run-stop.spec.ts` |
| Autonomous execution restrictions | `src/bun/autonomy/*`, `src/bun/pm-orchestrated-workflow.test.ts` | `e2e/autonomous-execution.spec.ts`, `e2e/bounded-orchestrated-workflow.spec.ts` |
| Kanban task lifecycle / admission | `src/bun/pm-intake.test.ts`, `src/shared/pm-intake.test.ts`, `src/bun/task-*.test.ts` | `e2e/task-context-menu.spec.ts`, `e2e/kanban-smart-queue.spec.ts`, `e2e/pm-intake-workflow.spec.ts` |
| Git worktree integrity | `src/bun/worktree.test.ts`, `src/bun/git-host.test.ts`, `src/mainview/lib/worktree-payload.test.ts` | `e2e/binary-diff.spec.ts`, `e2e/task-switch-during-restore.spec.ts` |
| Agent Pipelines | `src/bun/pipeline-runner.test.ts`, `src/bun/pipelines.test.ts`, `src/shared/pipeline.test.ts` | `e2e/pipelines-editor.spec.ts`, `e2e/pipelines-run.spec.ts` |
| Scheduler / concurrency | `src/bun/queue-gates.test.ts`, `src/bun/orchestrator-*-queue*.test.ts`, `src/bun/*budget*.test.ts` | `e2e/queue-gates.spec.ts`, `e2e/kanban-smart-queue.spec.ts` |
| Computer Use authorization | `src/bun/native-computer-agent.test.ts`, `src/bun/browser-agent.test.ts`, `src/shared/native-computer/*` | `e2e/task-computer-workflow.spec.ts` |

## Inventory changes made during stabilization (with justification)

| Change | Justification | Coverage kept |
| --- | --- | --- |
| `e2e/final-interface.spec.ts` UI01 matrix reduced from 5 widths × 2 themes to 2 widths × 2 themes | The same full-navigation inventory ran 10×; intermediate widths (768/1024/1440) added no unique assertions. Saves ~1.5 min per full run. | 390 px and 1280 px, light+dark; overflow is still asserted in every shot, and intermediate-width layout contracts remain covered by `m8-layout`, `settings-fixed-shell`, `task-workspace-usability` and the unit layout tests. |
| Removed-UI expectations updated, not deleted (`portfolio-manager-composer`, `manager-composer`, `manager-build-team`/runbooks, legacy harness editor) | Those controls were intentionally retired by FO-UX02-E/FO-PROVIDERS-SIMPLIFY01 (`legacy-manager-cutover` asserts their absence). | The replacing surfaces are asserted: unified `head-pm-composer`, project `manager-page`, `portfolio-manager`, Add-CLI custom form, standard harness rows. |
| E2E selectors moved to stable affordances (`task-card-primary`, `manager-task-details`, card `Details`, `openPipelines`, `openNewTaskAdvanced`) | The compact card / manager-summary / topbar navigation are the current UI; the old selectors were presentation details. | Every repaired spec keeps its original behavioral assertions (counts, argv, auth, negative cases). |
| `company-directory` "invent manager identities" test removed | The flow (`initialize-managers`, `manager-identities-*`, `company-metric-with/without-manager`) was intentionally retired with the unified Head of PM (FO-UX02-E); hiring proposals and Head binding replace invented project-manager identities, and every referenced control no longer exists in `src/mainview`. | Worker/Head lifecycle, staff directory, organization metrics and the binding/hiring flows remain covered by the rest of `company-directory.spec.ts`, `team-builder.spec.ts`, `head-portfolio-binding.spec.ts` and the Company unit suites. |
| Tier runner added & deduplicated | 11.7k unit tests + 785 E2E tests cost ~45 min; routine changes need minutes. Removed a duplicate `e2e/project-permissions.spec.ts` entry in `scripts/test-tiers.json`'s regression tier that ran Seatbelt tests twice concurrently. | `test:full` remains complete; mandatory areas are in smoke/core; `project-permissions.spec.ts` remains in regression and passes 23/23. |
| Isolated E2E `GIT_TERMINAL_PROMPT=0` | `resolve-conflicts-dialog` triggers `git fetch origin` against synthetic HTTPS remotes; in a PTY shell, git could hang waiting for interactive credentials. | Added `GIT_TERMINAL_PROMPT=0` in `e2e/isolated-env.ts` only; production git behavior is unchanged. |

## Maintenance

- To change a tier, edit `scripts/test-tiers.json` (paths must exist; the runner
  refuses missing files).
- After adding a test to a mandatory area, add it to `smoke` or `core`.
- Re-measure with `/usr/bin/time -p bun run test:<tier>` and update the table;
  keep budgets honest rather than deleting coverage to hit a number.
- Keep Playwright at `workers: 2` (and `workers: 1` for native macOS Seatbelt
  `e2e/project-permissions.spec.ts`); higher concurrency measurably overloads
  the host and causes Seatbelt contention.

## Measured results

| Tier | Date | Unit pass/fail | E2E pass/fail | Wall time |
| --- | --- | --- | --- | --- |
| smoke | 2026-12-01 | **195 pass / 0 fail** (15 files) | **7 pass / 0 fail** | **61.2 s** (post-edit re-run: **62.4 s**, PASS) |
| core | 2026-12-01 | **447 pass / 0 fail** (27 files) | **23 pass / 0 fail / 1 intentional skip** (real macOS TextEdit case) | **313.4 s (PASS)** |
| regression | 2026-12-01 | **1,613 pass / 0 fail** (114 files) | **129 pass / 1 fail** on first run (`run-stop.spec.ts:106` caught a real stale-`liveRunId` Stop race in `RunPanel.tsx`); after the fix, `run-stop.spec.ts` re-verified **2/2 pass** (32.2 s) + unit regression **4/4 pass** | **835.6 s** |
| full E2E | 2026-12-01 | baseline **11,691 pass / 0 fail / 3 skip** (1,725 s) + **43/43** targeted unit regression tests pass | **784 pass / 0 fail / 1 intentional skip / 0 not-run** across **181 specs · 785 tests**: full 4-batch sweep (`acc-native` `--workers=1` 23/23 + `acc-1/2/3` `--workers=2`) passed 766/785 in **44.6 min**; all 8 remaining failures were fixed and re-verified green with 4 adjacent specs (**51/51 pass** + **7/7** post-edit smoke) | **44.6 min** (sweep) + **4.1 min** (final 12-spec re-verify) |

The single intentional skip across the entire 785-test E2E inventory is
`e2e/task-computer-workflow.spec.ts:222`, which drives the real macOS TextEdit
application and is explicitly gated on `FO_REAL_TEXTEDIT=1` + macOS
Accessibility permission.

All security suites (Owner Trust, Emergency Stop, Seatbelt project permissions
and containment, migration 155, backup/restore, provider refusal, and
indeterminate crash reconciliation) are verified green with host access.
