# Provider runtime

FO-PROVIDERS-RUNTIME01 is the execution contract between Router 2.0, AccountCore, and the supported harnesses. Opening AI Resources or Settings can check enabled executables and display recorded fixtures. It sends no inference request.

## Capability states

Each capability is `supported`, `unsupported`, or `unknown`. Unsupported is reported. It is not emulated. Installation, authentication, model entitlement, account identity, and a completed inference are separate facts.

| Harness | Binding | Developer | Reviewer | Parallel accounts | Identity | Live execution |
| --- | --- | --- | --- | --- | --- | --- |
| Codex | Exact `CODEX_HOME` | `workspace-write` when authorized later | `read-only` | Distinct directories | Unknown | Not authorized |
| Claude Code | `CLAUDE_CONFIG_DIR` after HOME-access acceptance | Bounded edit tools | Read, Glob, Grep | Serialized | Unknown | Not authorized |
| Cursor | Ambient Keychain only | Blocked | Blocked | Unsupported | Unknown | Not authorized |
| Antigravity | ACP session | Recorded fixture | Recorded read-only fixture | Serialized while subjects are unproven | Unknown | No managed launcher |
| Gemini CLI | Headless JSON | Recorded fixture, including when the CLI is missing | Recorded read-only fixture | Serialized while subjects are unproven | Unknown | No managed launcher |
| fx | Gateway account | Recorded ACP fixture | Recorded read-only fixture | Same gateway serializes | Upstream unknown | No managed launcher |
| DeepSeek DSH | No admitted account adapter | Blocked | Blocked | Unsupported | Unknown | Not authorized |
| OpenCode, Copilot and other custom commands | Command configuration only | No managed adapter | No managed adapter | Unknown | Unknown | No managed launcher |

Passive inventory uses the exact built-in harness for each service. Disabled harnesses can still have an executable path. They are excluded from login and version probes during inventory. A missing prerequisite can make an installed harness unavailable. An alias cannot supply the built-in's authentication or version. A manual login cannot qualify a managed role.

## Completion evidence

Recorded transports check the terminal event and reject contradictory or failed outcomes. A Codex receipt requires the selected model to be confirmed. The fx receipt binds the selected gateway. Upstream identity and billing remain separate. Gemini plans retain the selected CLI home. A recorded plan starts no provider process, even when the executable exists.

The project CLI drivers have separate lifecycles. Antigravity's headless driver checks the structured result and process termination. The Gemini stream needs a matching initialization, a single successful terminal result and successful supervisor exit. A stop request takes precedence over a racing success. Generic command completion alone leaves model use unknown, including whether inference was local or external.

The API balance at `https://api-docs.deepseek.com/api/get-user-balance/` describes DeepSeek API credit. It does not identify the DSH harness account. This milestone does not call it.

## Codex and Claude

Codex plans use `codex exec --sandbox workspace-write` for Developer and `read-only` for Reviewer. `danger-full-access` is refused. Turn token counts are attributable. A cumulative total without a previous baseline stays Unknown. `usedPercent` is not a remaining-request count. Reset credits are not redeemed.

Claude plans use `--permission-mode dontAsk` with an allow-list. `--dangerously-skip-permissions` and `bypassPermissions` are refused. `~/.claude.json`, HOME, and the macOS credential store are not isolated by `CLAUDE_CONFIG_DIR`. Concurrent Claude profiles take one credential-store lock. A session from another profile cannot resume.

For registered profiles, passive status uses the selected registration’s recent check. A missing check leaves authentication unknown. Claude checks require HOME consent and the registered directory identity. Changing the selected Claude executable path invalidates its cached status. A competing account or QA storage override blocks the managed check. Neither the ambient account metadata nor its usage establishes a profile balance. Recorded checks are labeled as fixtures.

Managed Claude profiles share one credential-store slot. The scheduler caps reservations and the run transaction checks for a conflicting active Claude run before consuming approval. Ordinary Claude quality reviews use bounded print with read-only tools. Codex reviews use ask mode. A cancelled review cannot claim the task after a late approval.

## Cursor

Cursor's CLI checks that `/usr/bin/sandbox-exec` is executable and then applies a nested seatbelt. ForgeOrbit's outer Seatbelt returns `EPERM` for that check. Allowing the helper still returns `sandbox_apply: Operation not permitted`. A successful nested apply would also be rejected, because a replacement profile could drop ForgeOrbit's file rules. The production profile does not grant `sandbox-exec`.

The managed contract records an escalation proposal with `authorizesExecution: false`. Isolated execution fails before launching Cursor. Manual Kanban tasks can use the Cursor adapter under the applicable Owner and task permission rules. Cursor's manual `auto` mode uses `--force` and `--sandbox disabled`, so review the mode before starting the task.

## DeepSeek DSH

Assessed versions 0.2.1-rc.5 and 0.2.2-rc.1 stay `execution-unsupported`. A path Seatbelt allows a pre-existing hard link inside the project to read an outside inode. `workspaceHardLinkPreflight` refuses that tree. `killOwnedTree` records descendant pids, including a `setsid` child, while the parent is alive and then signals that set. Contained spawns use only stdin, stdout, and stderr. These controls do not admit DSH: component boot and unconfined reads remain. No `dsh` process is started.

## Receipts and recovery

Missing token fields stay null. Subscription runs do not inherit a calculated API price as a bill. A shared pool delta is assigned to a task only when a receipt names the run. Fixture and synthetic execution types are excluded from genuine model rankings, including a row that says `real-provider` but carries a synthetic source. Cancellation, timeout, and a missing structured result are not success and are not retried. A consumed grant and a completed run id are not launched again. QC PASS is what allows Done.

## Production pipeline (FO-PROVIDERS-PIPELINE01)

For ordinary recorded missions the scheduler calls `gateMissionProviderLaunch` after it has admitted the task, reserved the exact Router binding, and prepared the task workspace. The gate resolves the registered account through AccountCore, then calls `selectProductionTransport`. The default transport is the recorded fixture. A matching operation can name `spawnCodexViaTmux` or `spawnClaudeViaTmux`.

## Production launch binding (FO-PROVIDERS-LIVE-READY01)

`productionCodexLauncher` is `spawnCodexViaTmux`. `productionClaudeLauncher` is `spawnClaudeViaTmux`. `invokeAuthorizedLiveLauncher` calls those functions only after `assessTrustedLiveAuthorization`. That assessment now verifies a native Owner proof for the exact operation. On this unsigned process the result is method `native-owner-proof`, `executionReady` false, and code `application-identity-unestablished`. A bearer token, an `approved` field, a forged authorization object, and `AGETOR_PROVIDER_LIVE_SPAWN` do not change it. Deployment and infrastructure authorization stay on the separate unsupported channel. The protocol, enrollment, and restore rules are in [owner trust](owner-trust.md).

A test may bind a fixture transport. That fixture reports provenance `qa-fixture`, launcher `none`, and `processStarted` false. A synthetic proof may reach `admitVerifiedFixture` only. That path also reports `processStarted` false and refuses if `executionReady` is true, so it cannot become a way to call the production launcher. It is not the production launcher.

FO-OWNER-TRUST02 embeds the helper and keeps that assessment closed on an ad-hoc or QA process. FO-OWNER-LOCAL01 keeps it closed until the bundle is signed by the pinned local Owner certificate and a real Owner authentication exists. Public Apple distribution requirements are not part of the product. A mission tick that somehow observed an execution-ready proof returns `live-lease-withheld` and still does not open a lease. The test spy `observeAuthorizedTransportForTest` runs after `admit` and does not call either launcher.

The ordinary mission gate refuses live selections before dispatch. A recorded lease can use the configured worker, account and provider limits without entering the Claude credential store. The scheduler recounts reservations after settlement so a released slot can serve the next eligible task in the same tick.

### Objective missions

Objective missions take a separate route through employee execution and quality review. Review the selected profile, model, role, workspace and operation before confirming. Planning can itself use a provider. In production, real starts require an eligible installation and native Owner approval. Project grants apply only to covered steps. A policy revision that differs from the operation blocks execution, including an operation with no policy revision under a covering policy. Never treat an accepted plan, a recorded result or a prepared preview as launch authorization.

The scheduler claims an operation for the exact mission, task and worker slot. The supervised gate binds the current approved plan and revision, task, profile, role, operation and reservation. A stale operation cannot spend a policy launch. The Reviewer needs independent read-only scope and the applicable implementation and test evidence. A managed Claude operation also needs the shared credential slot. A rejected request never becomes recorded success.

After an interruption, inspect the task and Activity. An unchanged, unstarted supervised review can request a fresh confirmation. A consumed or uncertain operation remains on hold. Only unclaimed reservations can be refunded. Closing a consumed run releases capacity and preserves the charge against the launch budget. Confirmation does not imply successful completion, publication or Owner acceptance.

Codex authentication for an inert QA stub plus a `synthetic-authenticated` marker is a recorded-fixture diagnostic. It is not a verified OpenAI subject. The same stub prints `0.0.0-qa`. That text parses as an old CLI, so a model floor would refuse GPT-6.1 Sol before the recorded driver starts. The floor stays in force for every other binary. It is skipped only when the Codex driver is `fake` and the executable bytes are exactly the inert QA stub, because that file is not Codex and the recorded driver does not query the model catalog. Claude keeps the same identity rule. `CLAUDE_CONFIG_DIR` still does not isolate HOME, `~/.claude.json`, or the macOS credential store. Concurrent Claude profiles stay serialized. Identity stays Unknown. No credential file is read to prove otherwise.

Durable run rows remain the result contract. A recorded dispatch event carries provenance `recorded-fixture` and phase `running`. Missing structured success is not success. A failed, cancelled, timed-out, or indeterminate result is not retried. A completed run id and a consumed grant are refused. Owner-facing labels distinguish Developer completion, QC PASS, changes requested, rework, Owner acceptance, and task DONE. A task is not shown as provider-running unless its mission phase is actually running.

Analytics reads one run record. Task, employee, provider, model, account, project, cluster, mission, and company views are filters over that record. Synthetic and fixture execution stay out of genuine token totals and model rankings. Subscription consumption stays Unknown unless a genuine receipt names the run. Calculated API rates are not subscription bills.

The Owner approval surface lists the provider, account, model, task, workspace, role, mode, filesystem, terminal, git, browser, and Computer Use limits. It states that an external process will not start. Ordinary navigation does not call the launcher. Cursor and DeepSeek stay blocked. Antigravity, Gemini CLI, and fx still have recorded fixtures only and no authorized production transport. Genuine provider execution is not verified.

Developer work still enters through `reviewEmployeeExecution` and `startEmployeeExecution`. Reviewer work still enters through `prepareQcReview` and `startQcReview`. The Reviewer plan is read-only: Codex `read-only`, Claude tools `Read,Glob,Grep`. `CHANGES_REQUESTED` uses the existing rework decision. Done uses `acceptAuthorizedTaskDone` and still requires the review column plus QC PASS. A provider text result does not create files and does not mark Done.

A recorded lease is in memory for one launch. `spawnAgent` consumes it, attributes the run to that account, writes `executionType` `synthetic` when the fake driver is on, and stores token counts with source `recorded-fixture`. A provider error, timeout, or indeterminate result exits non-zero and is not retried. Cancellation releases the autonomy launch slot and leaves the run cancelled. A paused mission checkpoint is recovered by the existing mission recovery path. Finished run ids and usage-accounting rows are not created again.

Opening Settings, AI Resources, Analytics, or a forecast does not open a lease and does not start a provider. Cursor and DeepSeek remain blocked. Antigravity, Gemini CLI, and fx still have recorded fixtures only. Genuine provider execution is not verified.

## Owner checklist for a later live acceptance

A later run needs a separate explicit Owner action. Opening this dashboard must not start it.

1. Name the provider, harness, and registered account.
2. Name the model and the execution mode.
3. Name the project and the task-owned workspace.
4. State the permitted actions and the filesystem, terminal, browser, and git limits.
5. State the maximum scope and the possible quota or API cost.
6. Show the cancellation control before the process starts.
7. Keep Cursor and DeepSeek excluded until their blockers change.
8. Do not treat a synthetic profile as a verified provider subject.

## Launch target (Direction 9)

The [launch-target classifier](../../src/shared/provider-launch-target.ts) uses the same executable resolution as the launcher. The only enforced compatibility rule is a model-specific minimum CLI version from `MODEL_MIN_CLI_VERSION` (currently Codex's GPT-6 rows). A real driver refuses a model with a minimum when the executable prints no version. The recorded fixture driver shows a warning. Passive screens show a version from an earlier explicit probe of the identical file. Sign-in, entitlement and capacity are separate checks.
