# ForgeOrbit feature catalog

This catalog documents ForgeOrbit's implemented, experimental, restricted, and planned capabilities by subsystem. It is deliberately more precise than the README: the README presents the product; this file records what the current source actually does, where a capability is bounded, and what remains unverified.

The catalog describes the **1.0.3 public preview**. It is not a claim that every provider, workflow, or platform path has been exercised end to end. When evidence is missing, the entry says so.

## Status vocabulary

| Status | Meaning |
| --- | --- |
| **Implemented** | The subsystem exists, has automated coverage, and is exercised by the app or CLI. Provider-dependent behavior can still be restricted. |
| **Experimental** | Usable for inspection and controlled testing, but the workflow, evidence model, or user experience may change. Not recommended for unattended production work. |
| **Restricted** | Implemented behind an authorization, platform, provider, or signing boundary that is intentionally closed. It must fail closed rather than silently degrade. |
| **Planned** | A documented direction. It is not shipped and must not be presented as available. |

A capability can be **implemented** as a service while its **real-provider execution** is **restricted**. ForgeOrbit reports those as separate facts.

---

## 1. AI Company OS

**Status: Implemented core, Experimental coordination**

ForgeOrbit models a small software company rather than a single chat session:

- **Workspace → clusters → projects.** The project registry remains the source of truth for repository paths. Clusters group projects and infrastructure logically; moving a project between clusters does not move its directory, change its git remote, or grant new execution authority.
- **Employees and roles.** Persistent AI employee identities carry a generated name, job title, role category, specializations, project/team membership, status, and append-only history. An employee is not the same thing as a harness, account, model, or CLI profile.
- **Role catalog and teams.** A vendored catalog of specialist role profiles is available for project teams. The catalog is static reference material; loading a role does not grant permissions or start a process.
- **Policies and authority.** Autonomy policies, project permissions, and Owner approval records are separate objects. A model response is never an Owner instruction, and an empty allowlist does not mean “all”.
- **Activity journal.** Material decisions (including Owner Trust enrollment, approval, refusal, consumption, revocation, and autonomy outcomes) are recorded as append-only activity entries.
- **Company analytics.** Portfolio, cluster, project, employee, provider, model, and account views are alternate filters over recorded run, forecast, and journal data.

### Limitations

- The Company OS is a local single-Owner model. There is no multi-user or team-account synchronization.
- A cluster is organizational metadata; it is not a VPS, a separate model budget, or a runtime boundary.
- Hiring, team recommendation, and some Head coordination paths are **Experimental**: proposals require explicit Owner approval and may change.
- Catalog roles are prompts and reference documents, not verified capabilities. The routed/employed model still decides what actually runs.

---

## 2. Head of PM

**Status: Experimental**

One portfolio-level AI manager, scoped to the workspace, a cluster, a project, or a single task:

- Scoped conversation with retrieval limited to the selected scope.
- Initiative decomposition, cross-project prioritization, and escalation to the Owner.
- Digest-bound board proposals covering create, edit, prioritize, admit, stage-ready, assign, plan execution, execute, request QC, rework, and complete.
- Project/cluster ownership and lifecycle checks at proposal creation **and** approval.
- Rejection is a separate action; approval is not a blanket permission for future work.

### Limitations

- The Head cannot execute a worker, deploy, or approve its own proposal. Owner approval remains mandatory in Supervised mode.
- Head text is untrusted model output. It cannot mint Owner proofs, change policies, or widen its own scope.
- Project Manager history remains readable as a legacy surface. It is not a second active manager.
- A model-backed turn is a provider call. It is not verified live in this preview.

---

## 3. Multi-agent orchestration

**Status: Implemented**

- Per-task **git worktree isolation** (when the workdir is a git repository), with a pinned base revision and a recorded checkout branch.
- Resumable harness sessions where the adapter supports them (Claude Code, Codex, Gemini), plus an ACP path for fx.
- Live structured transcripts with persisted run events, replay after panel reopen, and server-sent events.
- Follow-up messages, saved message backlog, file references, slash commands, and attachment references.
- Background subagents/workflows with their own streams and completion handling.
- Cancellation, boot reconciliation of orphaned runs, retry recovery, and process cleanup.
- Worker concurrency budgets and dependency-aware dispatch.

### Limitations

- A worktree is a repository isolation mechanism, not a complete security sandbox.
- Some adapters are one-shot per turn; “resume” semantics differ by provider.
- A run that succeeds is not an accepted task. Review and Owner acceptance remain separate.
- Live provider execution remains unverified in this preview.

---

## 4. Intelligent Kanban

**Status: Implemented**

- Seven columns: **Backlog, Inbox, Ready, Running, Blocked, Review, Done**.
- Five urgency levels with persistent manual ordering inside each level.
- Drag-and-drop ranking persisted across sessions.
- Dependency-aware smart queue, WIP/concurrency gates, and priority-aware dispatch.
- Task types (task, bug, spike), branch naming, isolation/base-ref selection, and per-task models/effort.
- Task context menu, unread assistant-message indicator, filters, search, and archived-task freeze.
- Run panel with transcript, terminal, diff, references, pending interactions, and stop control.

### Limitations

- Board semantics are local to one ForgeOrbit profile.
- Moving or archiving a task can trigger worktree/branch cleanup; review the teardown preview before deleting.
- Automatic Done is limited to authorized autonomy policies. The default path requires independent QC and Owner acceptance.

---

## 5. Autonomous development

**Status: Restricted**

ForgeOrbit implements three policy modes:

- **Supervised** — the Owner authorizes plans and required actions.
- **Autonomous** — Head may create/assign tasks, launch permitted workers, run QC, request bounded rework, and update mission status inside an activated policy.
- **Full Autonomy** — adds automatic completion when QC PASS and the policy explicitly allow it, inside a scope, duration, budget, and permission list.

The policy envelope includes authorized projects/clusters/tasks, roles, providers, models, accounts, concurrency, launch count, duration, rework limits, QC/completion rules, memory approval, router preset, expiration, and optional fixed test commands. The engine intersects applicable policies, takes the minimum limits, checks lifecycle/expiration/budget/concurrency, and records the outcome.

Observed practical tests, when authorized, run through the existing offline Seatbelt profile with network denied and a task-owned workspace. A pass requires the sandbox, exit code 0, and an evidence digest.

### Limitations

- **Live provider execution is not authorized or verified in this preview.** Recorded fixtures and the mission scheduler exist; a live launch still requires Owner Trust and remains closed on an ad-hoc build.
- Cursor and DeepSeek remain outside the autonomy envelope.
- Monetary caps are advisory; the engine refuses policy activation when an enforceable cap is required but unavailable.
- Automatic memory persistence is limited to PASS reviews with verified observations and the policy's `auto-low-risk` setting.
- Remote deployment and destructive infrastructure actions remain on the always-denied list or the separate unsupported channel.

---

## 6. Visual Agent Pipelines

**Status: Implemented**

- React Flow graph editor with typed steps and edges.
- Prompt-per-step configuration, model/harness selection, joins, branching, retries, checkpoints, and cancellation.
- Pipeline run snapshots with active steps, join arrivals, block reasons, and step records.
- Import/export of reusable pipeline definitions.
- Integration with board tasks and worktrees for step execution.

### Limitations

- Pipeline steps run through the same provider and authorization boundaries as ordinary tasks. A pipeline does not bypass provider restrictions.
- A blocked step is surfaced, not silently retried indefinitely.
- Pipelines are orchestration graphs for AI agents; they are unrelated to GitHub Actions/CI-CD.

---

## 7. Execution plans and scheduling

**Status: Implemented**

- Project execution plans with ordered stages, dependencies, and owner-approval checkpoints.
- Execution batches with concurrency and pause/recovery behavior.
- **UTC task scheduling** with a local-time preview.
- Recurring task templates with configurable recurrence, overlap prevention, missed-occurrence policy, and manual-first submission defaults.
- Forecasts and dependency critical paths derived from recorded evidence.

### Limitations

- Scheduling is local; ForgeOrbit does not guarantee wall-clock execution at the exact scheduled second.
- A paused, draining, or recovering project can hold work even when its calendar slot arrives.
- Forecasts do not reserve provider quota or start work.
- A hard monetary cap cannot be enforced by the current runtime and is refused when required.

---

## 8. Multi-provider integration

**Status: Implemented discovery and adapters; Restricted live execution**

| Tool | Discovery / configuration | Execution boundary |
| --- | --- | --- |
| Claude Code | CLI discovery, tmux sessions, model/mode pickers, transcripts, follow-ups, subagent streams. | Manual task execution supported. Managed mission execution remains behind Owner authorization. Live execution unverified in this preview. |
| OpenAI Codex | Structured turns, thread resume, model selection, `CODEX_HOME` binding, model/CLI version floors. | Adapter implemented. Codex is discoverable but may need to be enabled in Settings. Live execution unverified. |
| Gemini CLI | Discovery, model catalog, tmux-backed structured turns. | Adapter implemented. Live execution unverified. |
| Antigravity | CLI discovery, local auth detection, manual harness/model flow. | Manual flow only. Live execution unverified. |
| fx | Agent Client Protocol adapter, Gateway model discovery, rate-limit recovery. | Adapter implemented. The Gateway account is not the upstream account. Live execution unverified. |
| Cursor | Manual task adapter with structured output, model and mode controls. | Isolated autonomous execution is blocked by the nested macOS sandbox conflict. Manual tasks use Cursor's own permission model; `--force`/sandbox-disabled modes require review. |
| DeepSeek DSH | Installed-CLI detection and optional custom manual harness. | **Detection only; not runnable agent execution.** Autonomous execution remains blocked; the installed CLI's headless profile needs a DeepSeek API key. |
| Custom CLI | Configurable executable, arguments, prompt delivery, captured output. | Behavior depends on the configured command; ForgeOrbit cannot verify its sandbox or semantics. |

Provider discovery reports installed binaries, versions, login status where the CLI reports it, and a readiness matrix. It is intentionally conservative: installation, authentication, model entitlement, account identity, quota, and a completed inference are separate facts.

### Limitations

- A discovered CLI is not a guarantee of unattended execution, entitlement, or quota.
- Provider accounts can share credentials, subscriptions, and quotas. ForgeOrbit does not sum or infer shared capacity without evidence.
- Cursor and DeepSeek have hard blockers; they are not emulated or bypassed.
- Provider model catalogs can change independently of ForgeOrbit.

---

## 9. Smart Model Router

**Status: Experimental**

A deterministic, explainable routing service:

- Structured requirements (task type, complexity, capabilities, tools, permissions, context, quota demands, priority).
- Two-stage evaluation: strict eligibility elimination, then multi-attribute scoring and ranking.
- Policies such as quality-first, balanced, cost-efficient, fastest-eligible, and preserve-limited-resources.
- Account/harness/model allowlists, permission limits, spending constraints, concurrency caps, and Owner restrictions.
- Explicit options, exclusions, provenance, approvals, and unknowns.
- Read-only preview endpoints; routing never starts a harness or selects the actual execution account.
- Head execution plans record the reviewed harness, model and mode. The Router evaluates the exact resource when available and marks unmatched proposals as unevaluated. Historical plans with placeholder scores show an unverified warning. The original records are preserved.

### Limitations

- The Router is **advisory**. A recommendation is not an execution grant; the final launch still passes Owner Trust, policy, account, sandbox, concurrency, and budget checks.
- Configured model tiers guide cold starts. Measured latency requires at least three qualifying observed durations. Missing evidence stays Unknown.
- Real login/model/effort/billing verification sources are limited; many real candidates remain conditional.
- Portfolio previews are calculations; they do not reserve capacity.

---

## 10. Brain and semantic knowledge retrieval

**Status: Implemented; semantic quality Experimental**

- Local multilingual embeddings (`Xenova/paraphrase-multilingual-MiniLM-L12-v2`, 384 dimensions) through `@xenova/transformers`, with no embedding API call and `allowRemoteModels` disabled.
- Company/project memory scopes, knowledge inheritance (Company → Cluster → Project), source-aware retrieval, and explicit grants.
- Hybrid search with a **lexical fallback** when the packaged model cannot load.
- Brain extraction candidates, hypotheses, quality checks, snapshots, and restore-aware storage.
- Markdown knowledge base with provenance and bounded context, treated as untrusted data rather than system instructions.

### Limitations

- The embedding model is packaged into the app and increases bundle size.
- If the model cannot load, semantic-only search returns `semantic-unavailable` with no matches. Hybrid search can still match words and reports `lexical`.
- Approval saves the reviewed document before publishing a memory. Interrupted publications resume on reopen. See [Brain storage and retrieval](architecture/brain-embeddings.md).
- Retrieval is bounded; source material can be excluded by budget.
- Knowledge text is data. It cannot grant permissions, alter policies, or override Owner/system rules.

---

## 11. Evidence-based self-improvement

**Status: Experimental; off by default**

ForgeOrbit can turn repeated, verified execution evidence into **versioned instruction or skill text**, evaluate that text against frozen fixtures, and inject an approved version into later eligible launches.

- Targets include specialist role instructions, prompt templates, reusable skills, project guidelines, procedures, checklists, decomposition strategies, recovery/context strategies, and non-security workflow configuration.
- Lifecycle: `observed → proposed → evaluating → evaluated → approved → active → monitoring → retained` or `rolled_back`, with terminal `blocked`, `rejected`, and `expired`.
- Version rows are insert-only. Rollback restores the last known good version.
- Activation is project-scoped and low-risk by default; global/role-wide activation is refused from a fixture pass.
- The engine refuses text that asks for broader permissions, autonomy/security changes, credential handling, disabled QC/evidence, prompt injection, another project's path, shell commands, provider-limit bypass, or protected system instructions.
- The Owner enables the engine and the relevant policy flags. Cursor and DeepSeek are ineligible evaluation resources.

### Limitations

- **This is not neural-network training.** It does not change model weights, provider quotas, or Owner permissions. It versions text and evaluates it against fixtures.
- Provider-backed drafting requires an explicit opt-in; otherwise a deterministic preparer runs.
- A fixture pass cannot activate a global or role-wide version.
- Real-run monitoring does not yet feed the rollback; no production surface registers fixtures, so the Head's automatic loop cannot reach a pass outside tests.

---

## 12. AI-assisted project planning

**Status: Experimental**

- Project creation wizard: attach a repository or clone one, choose stack/technology signals, and register the project.
- Project interview: guided requirements capture, producing `IDEA.md` and `PRD.md` drafts that require explicit Owner confirmation before writing.
- Plan proposals and task decomposition with dependency awareness.
- Estimates and forecasts that preserve Unknown values and show their evidence.
- Project rules and knowledge context used by planning and execution.

### Limitations

- Planning output is advisory. Tasks and plans still require Owner action; a model cannot approve or execute them.
- Interview and planning flows are Experimental and may change.
- Estimates are not guarantees; missing measured outcomes produce heuristic ranges or Unknown values.
- Writing planning documents changes project files only after explicit confirmation.

---

## 13. Git and GitHub integration

**Status: Implemented**

- Detection of GitHub, GitLab, and Bitbucket remotes (HTTPS, SSH, and scp-style).
- Clone-as-project, branch listing, per-task worktree branches, diffs, binary previews, and worktree teardown previews.
- Pull request and issue inspection, comment threads, issue-to-task creation, PR creation from a task, and conflict-resolution workflows.
- Commit-and-push from the run panel, with explicit Owner action.
- Multiple git-host identities/tokens, private-repository hints, and provider-specific API bases.
- Git status and branch drift tracking, including a recorded checkout branch distinct from the created task branch.

### Limitations

- Requires network access and a provider account/token for private or write operations.
- Token scopes and provider permissions are enforced by the git host; ForgeOrbit cannot grant access the token does not have.
- Agents may create local commits, but **the Owner performs pushes/publication** unless an explicit task workflow says otherwise.
- Conflict resolution can change repository state; review it like any other agent-produced change.
- Remote deployment is not part of git integration and remains blocked by default.

---

## 14. Computer Use

**Status: Restricted**

Two guarded automation surfaces:

- **Browser automation** via Playwright Chromium, with a per-turn grant, visible target/limits, and session cleanup.
- **Native macOS Computer Use** via the Accessibility API, with a separate one-turn grant bound to the requesting manager/task.

Both are intended to be explicit, scoped, and cancellable.

### Limitations

- A grant is required for every turn/session; capability does not inherit to workers or other projects.
- The public preview is ad-hoc signed, so Owner Trust–dependent authorization fails closed. Computer Use may therefore be unavailable in this preview.
- Browser automation uses a bundled Chromium for Testing, not the user's Chrome profile; it does not inherit browser sessions.
- Native accessibility automation requires macOS Accessibility permission and is limited to what the grant names.
- ForgeOrbit's outer Seatbelt can conflict with nested sandboxes. This is why Cursor's autonomous path is blocked rather than forced.

---

## 15. Independent quality control

**Status: Implemented**

- A separate reviewer pass with its own read-only contract (for example Codex `read-only` or Claude `Read,Glob,Grep`).
- Diff inspection, evidence checks, and explicit outcomes: **PASS**, **CHANGES_REQUESTED**, **BLOCKED**.
- `CHANGES_REQUESTED` can schedule bounded rework; `BLOCKED` does not complete a task.
- QC PASS is required for the supported Done paths. Done remains a manual Owner action unless an authorized autonomy policy explicitly allows automatic completion.
- QC recovery and evidence repair surfaces for interrupted or missing reviews.

### Limitations

- QC is independent of the implementing agent, but it is still an AI review, not a formal proof.
- A provider error, timeout, or missing structured result is not a PASS.
- Reviewer execution has the same provider restrictions as any other run.
- The Owner remains responsible for final acceptance.

---

## 16. Resource analytics

**Status: Implemented**

- Recorded run, token, cost, quota, and forecast views.
- Company/project/cluster/mission/employee/provider/model/account filters over the same run records.
- AccountCore quota evidence with separate windows, units, observation times, and reset evidence.
- Forecasts for tasks, groups, portfolios, capacity pools, and resource alternatives.
- Exports (CSV/JSON) that state their filter, period, eligibility rules, and coverage.
- Synthetic and recorded-fixture runs stay out of genuine token totals and model rankings.
- Missing money, quota, subscription usage, and identity stay **Unknown**.

### Limitations

- Analytics describes recorded evidence. It does not refresh a provider, read credentials, or start a CLI.
- Provider-reported billing, calculated API cost, subscription-covered usage, and internal/unknown categories are kept separate and are never added across currencies.
- A per-task subscription-quota consumption is Unknown unless a genuine receipt names the run.
- Some scans are capped; the UI and exports state when a scope is truncated.
- Genuine billing reconciliation is unverified for this preview.

---

## 17. Security, authorization, and Owner Trust

**Status: Owner Trust Restricted; Emergency Stop and containment Implemented**

### Owner Trust

- macOS Secure Enclave P-256 key with `userPresence` access control.
- LocalAuthentication proof bound to an operation digest, challenge nonce, application identity, scope, policy revision, task/mission digest, and expiry.
- Pinned local Owner signing identity; ad-hoc, unsigned, QA, synthetic, and unpinned identities are **unestablished** and cannot enroll or satisfy execution.
- Single-operation and bounded-mission grants; consumption is a SQLite transaction.
- Restore onto another directory/machine seals the profile and marks active enrollments restored-inactive.
- Owner Trust decisions are written to the activity journal.

**Restricted:** The public preview is ad-hoc signed. It is not the pinned Owner identity. Enrollment and execution-ready proofs are refused, and the failure is reported rather than bypassed.

### Emergency Stop

- Immediate stop control that cancels live runs and pauses dispatch.
- Refuses new autonomous launches, cancels unclaimed reservations, and writes a recovery journal.
- Clearing the stop does not resume missions or recreate permissions.

### Permissions and containment

- Loopback API bound to `127.0.0.1` by default with a per-launch bearer token compared in constant time.
- Project permissions, access modes, filesystem limits, worktree isolation, and provider-specific sandbox contracts.
- Use local provider sign-in for authentication. See [Backup and recovery](#18-backup-and-recovery) for the scope of snapshot exclusions.
- The headless core can bind a wildcard address only with an explicit environment override and a startup warning; the desktop app always uses loopback.

### Limitations

- A loopback bearer token proves the caller saw the launch token; it is **not** an Owner proof.
- ForgeOrbit does not disable macOS Gatekeeper, SIP, or TCC.
- The threat model does not resist an attacker who already controls the Owner's unlocked session, the Secure Enclave, or the OS.
- Owner Trust code is in the repository; a local process with write access could modify it, but cannot install a trusted build without the Owner's signing/authentication.

---

## 18. Backup and recovery

**Status: Implemented**

- Portable profile snapshot export with preview, integrity verification, and restore.
- Relinking moves the registered project, its notes, inheritance, preferences and verified task folders. The Activity Journal retains the original event paths and includes those events when filtering by the new project. Resolve missing task folders or conflicting project registrations before retrying. Review and approve operations again for the new location.
- SQLite database, migrations, Brain index, knowledge, and application state coverage.
- Profile-root credential files and provider sessions stay local. Export and import filter saved provider environment overrides. Only standard locale values for `LANG`, `LC_ALL`, `LC_CTYPE`, `LC_MESSAGES`, `LC_TIME`, `LC_NUMERIC`, and boolean `CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION` are portable. Check local sign-in and set up any other required variables on the destination.
- Owner Trust state sealed on restore; restored public keys cannot sign.
- Rollback guidance for failed upgrades, including the rule that a newer database must not be opened by an older bundle.

### Limitations

- A restore is not a merge; it replaces profile state in the destination.
- Private keys are not in the snapshot because they were never in SQLite.
- External provider state (quotas, remote repositories, subscriptions) is not backed up.
- Snapshots are unencrypted. Earlier exports can contain saved provider environment values, including credentials. Keep them private. Arbitrary notes, task text, files and custom CLI arguments are outside the environment filter.
- If an earlier import fails the database digest check, leave it inactive. In Backup and recovery, verify the original trusted snapshot again, preview it and import it into a new managed folder. Inspect the replacement before preparing activation. Never change the existing copy or its integrity records to make it pass.
- Always close ForgeOrbit and verify all owned processes have exited before copying a profile.

---

## 19. Local-first architecture, CLI, and local API

**Status: Implemented**

- Electrobun native webview + Bun main process; no hosted orchestration service.
- SQLite for tasks, runs, events, policies, accounts, knowledge, and provenance.
- Loopback HTTP API with SSE and a per-launch token.
- CLI (`forgeorbit`, backward-compatible `agetor`) with task, board, run, diff, pipeline, profile, project, bundle, and daemon commands.
- JSON output, `--data-dir`, `--port`, `--no-daemon`, and background core discovery.
- Headless core mode for CLI-driven and automated use.
- Disabled-by-default automatic updates; the preview does not update itself.

### Limitations

- The local API is not a remote API. Binding it beyond loopback is an explicit, warned override and is not the supported deployment model.
- The CLI and app must agree on the profile and API credentials; stale credentials are detected and refused.
- There is no cloud sync, multi-user collaboration, or hosted dashboard.
- The preview is not notarized and may be quarantined by Gatekeeper.

---

## 20. User experience, accessibility, and internationalization

**Status: Implemented; ongoing**

- Light and dark themes with macOS-native window chrome.
- Keyboard navigation, focus handling, and reduced-motion support.
- Responsive layouts for the board, run panel, settings, and modals.
- English and Russian UI copy with an i18n audit.
- Screenshots and documentation kept in the repository.

### Limitations

- Accessibility is continuously improved but has not been independently audited.
- Russian and English are the supported UI locales; provider output can be in any language.
- Some experimental surfaces may have less complete copy or keyboard coverage than the core board.

---

## 21. Platform, build, signing, and distribution

**Status: Implemented local builds; Public preview Experimental**

- Local personal macOS build (`bun run build:local`) with ad-hoc sealing and disabled updates.
- Clean-source public preview build (`bun run build:preview`) from a shallow clone of the committed revision, with `sourceDirty: false` provenance.
- Detached artifact manifest and provenance receipts.
- Stable release pipeline with Developer ID/notarization gates remains separate and is **not** used for the public preview.
- Owner signing with a local `ForgeOrbit Local Owner` certificate remains the personal trust path.

### Limitations

- The public preview is ad-hoc signed, not notarized, and not an Apple-verified publisher identity.
- The stable signing/notarization pipeline requires credentials not present in this preview.
- Automatic updates are disabled.
- No GitHub Actions, CI/CD, or paid infrastructure is required or configured.
- The preview is built and validated on macOS Apple Silicon only.

---

## 22. Planned directions

These are directions, not shipped features:

- Broader public-distribution signing/notarization or a durable trust model for ad-hoc previews.
- Complete live-provider acceptance and quota evidence.
- Resolution of the Cursor nested-sandbox and DeepSeek containment blockers.
- Deeper company-level planning, initiative tracking, and dependency visualization.
- More measured evidence for Router quality/cost and forecast calibration.
- Expanded accessibility and localization coverage.
- Larger-database and many-project performance work.

Nothing in this section should be read as an implemented capability or a release commitment.
