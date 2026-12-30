<div align="center">

<img src="src/assets/forgeorbit-icon.png" alt="ForgeOrbit" width="96" height="96" />

# ForgeOrbit

**Your agents. One orbit.**

**A local-first AI company operating system and multi-agent orchestration workspace for macOS.**

[![Platform](https://img.shields.io/badge/macOS-Apple%20Silicon-111?style=flat-square&logo=apple&logoColor=white)](#supported-platform)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue?style=flat-square)](./LICENSE)
[![Built with Bun](https://img.shields.io/badge/built%20with-Bun-fbf0df?style=flat-square&logo=bun&logoColor=000)](https://bun.sh)
[![Status: Experimental](https://img.shields.io/badge/status-experimental-orange?style=flat-square)](#experimental-status)

[Overview](#overview) · [Features](#features) · [Providers](#ai-provider-compatibility) · [Download](#download-and-install) · [Quick start](#quick-start-from-source) · [Architecture](#architecture) · [Feature catalog](docs/FEATURES.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)

</div>

---

> [!WARNING]
> **Experimental public preview.** ForgeOrbit is an actively developed, single-maintainer project. The first public preview is an **ad-hoc-signed, non-notarized macOS build** published for inspection and experimentation. It is not production software. Live provider execution, the complete end-to-end suite, and several Owner-protected capabilities remain unverified or unavailable. See [Experimental status](#experimental-status) and [Current limitations](#current-limitations).

## Overview

Coding agents are useful one at a time. Coordinating them across repositories — with real task state, isolated workspaces, review gates, resource limits, and a human owner who stays in control — is the harder problem.

ForgeOrbit is a local-first desktop application and CLI that treats a collection of AI coding agents as a small software company:

- **Plan at the company level.** A Head of PM works across a workspace of clusters and projects, drafts initiatives, decomposes work, and proposes board actions for Owner approval.
- **Execute on a real board.** Tasks move through Backlog, Inbox, Ready, Running, Blocked, Review, and Done. Each run gets its own git worktree, transcript, follow-ups, and evidence.
- **Orchestrate, don't just chat.** Visual Agent Pipelines, execution plans, urgency-aware scheduling, recurring tasks, and dependency gates turn individual prompts into repeatable workflows.
- **Keep the Owner in charge.** Independent quality control, explicit acceptance, Emergency Stop, scoped permissions, Owner Trust, and fail-closed authorization boundaries are part of the design — not an afterthought.
- **Stay local.** Project state, run history, the knowledge index, credentials references, and the orchestration engine live on the Mac. ForgeOrbit does not require a hosted orchestration service.

ForgeOrbit is built with [Electrobun](https://github.com/blackboardsh/electrobun), [Bun](https://bun.sh), React, SQLite, tmux, and git worktrees. It is a fork of the MIT-licensed [Agetor](https://github.com/alamops/agetor) project.

### What this preview is — and is not

| It is | It is not |
| --- | --- |
| A working local-first orchestration workspace you can build and inspect | A signed, notarized, production-ready macOS release |
| A public preview of the AI Company OS concept | A promise of live multi-provider execution on every machine |
| Ad-hoc signed so the bundle can be verified and run | Developer ID signed, notarized, or App Store distributed |
| Explicitly experimental, with limitations documented | Covered by commercial support, SLAs, or automatic updates |

## Screenshots

### Dashboard

![ForgeOrbit Home with sample projects, work awaiting review, and Emergency Stop](docs/screenshots/home.png)

### Project Kanban

![ForgeOrbit project board with Backlog, Inbox, Ready, Running, Blocked, Review and Done columns, assigned agents, priorities and execution status](docs/screenshots/kanban.png)

The dark-mode views use synthetic sample projects, tasks, and agent profiles. More surfaces: [Agent profiles](docs/screenshots/agents.png) · [Provider settings](docs/screenshots/providers.png) · [Pipeline editor](docs/screenshots/pipelines.png) · [Execution plans](docs/screenshots/execution-plans.png).

## Features

ForgeOrbit is organized as an operating system for an AI-assisted software company, with a deliberate separation between **what is implemented**, **what is experimental**, **what is restricted**, and **what is planned**. The detailed, subsystem-by-subsystem catalog with limitations and provider restrictions is in **[docs/FEATURES.md](docs/FEATURES.md)**.

| Feature group | What it does | Status |
| --- | --- | --- |
| **AI Company OS** | Workspace → clusters → projects → specialist employees, with roles, teams, policies, activity journal, and a vendored role catalog. | Implemented |
| **Head of PM** | One portfolio-level AI manager for scoped conversation, initiative decomposition, cross-project prioritization, and digest-bound board proposals that require Owner approval. | Experimental |
| **Multi-agent orchestration** | Per-task git worktrees, resumable harness sessions, live transcripts, follow-ups, background subagents, and cancellation. | Implemented |
| **Intelligent Kanban** | Backlog/Inbox/Ready/Running/Blocked/Review/Done, five urgency levels, persistent ordering, dependency-aware smart queue, WIP and concurrency gates. | Implemented |
| **Autonomous development** | Recorded mission scheduling and [supervised objective work](docs/architecture/provider-runtime.md#objective-missions) with assigned employees, scoped policies, independent QC, bounded rework and recovery. Real starts require separate authorization. | Restricted |
| **Visual Agent Pipelines** | A React Flow editor with typed steps, joins, retries, checkpoints, per-step prompts, and run snapshots. | Implemented |
| **Execution plans and scheduling** | Project execution plans, dependency stages, UTC task scheduling, recurring tasks with overlap prevention, and execution batches. | Implemented |
| **Multi-provider integration** | Discovery of locally installed CLIs, account binding, model catalogs, CLI version floors, and provider-specific adapters. | Implemented discovery; Restricted execution |
| **Smart Model Router** | Deterministic, explainable routing over capability, permissions, quota, cost, latency, and history evidence — advisory only, never an execution grant. | Experimental |
| **Brain and semantic knowledge retrieval** | Local multilingual embeddings, project/company memory scopes, knowledge inheritance, lexical fallback, and source-aware retrieval. | Implemented |
| **Evidence-based self-improvement** | Versioned instruction and skill proposals derived from recorded evidence, evaluated against frozen fixtures, activated only inside policy. **Not neural-network training.** | Experimental |
| **AI-assisted project planning** | Project creation interview, IDEA/PRD drafting, plan proposals, task decomposition, and estimates that preserve unknowns. | Experimental |
| **Git and GitHub integration** | GitHub/GitLab/Bitbucket detection, PR and issue inspection, worktree branches, diffs, commit/push, PR creation, conflict resolution, and multi-identity tokens. | Implemented |
| **Computer Use** | Guarded Playwright browser automation and macOS Accessibility automation with explicit, per-turn grants and visible limits. | Restricted |
| **Independent quality control** | A separate reviewer pass, evidence checks, QC PASS/CHANGES_REQUESTED/BLOCKED outcomes, and Owner-only Done acceptance. | Implemented |
| **Resource analytics** | Token, run, cost, quota, forecast, and task-level views over recorded evidence; unknown values remain Unknown. | Implemented |
| **Owner Trust** | Secure Enclave + LocalAuthentication proof architecture pinned to a local signing identity for high-trust actions. | Restricted |
| **Emergency Stop** | Immediate stop and dispatch pause across active runs, with a recorded recovery journal. | Implemented |
| **Backup and recovery** | Portable profile snapshots, preview, verification, restore and project relinking. New snapshots omit profile-root credential files and filter provider environment values. [Keep exports private](docs/FEATURES.md#18-backup-and-recovery). | Implemented |
| **Local-first architecture** | Local SQLite, loopback HTTP API, local process orchestration, and no hosted control plane. | Implemented |
| **CLI and local API** | `forgeorbit`/`agetor` CLI, background core discovery, JSON output, and a token-gated loopback API. | Implemented |

### What “experimental” and “restricted” mean here

- **Implemented** — the subsystem exists, has automated coverage, and is exercised by the app or CLI. Provider-dependent behavior may still be restricted.
- **Experimental** — usable for inspection and controlled testing, but the workflow, evidence model, or user experience may change; not recommended for unattended production work.
- **Restricted** — implemented behind an authorization, platform, provider, or signing boundary that is intentionally closed in this preview. It fails closed rather than pretending to be available.
- **Planned** — documented as a direction, not shipped. See the [roadmap](#roadmap).

## How it fits together

```mermaid
flowchart TD
    Owner["Owner"] --> Head["Head of PM"]
    Head --> Clusters["Clusters & Projects"]
    Clusters --> Board["Intelligent Kanban"]
    Board --> Queue["Urgency, dependencies & scheduling"]
    Queue --> Worktree["Isolated git worktree"]
    Worktree --> Harness["CLI harness adapter"]
    Harness --> Providers["Claude Code · Codex · Gemini · Cursor · Antigravity · fx · custom"]
    Providers --> Transcript["Live transcript & evidence"]
    Transcript --> QC["Independent QC review"]
    QC -->|"CHANGES_REQUESTED"| Board
    QC -->|"PASS"| Review["Owner review"]
    Review -->|"Owner accepts"| Done["Done"]

    Brain["Brain & knowledge retrieval"] -.-> Head
    Brain -.-> Harness
    Router["Smart Model Router"] -.-> Queue
    Trust["Owner Trust & permissions"] -.-> Harness
    Stop["Emergency Stop"] -.-> Queue
    Stop -.-> Harness
    Backup["Backup & recovery"] -.-> Board
```

The browser webview and the CLI both talk to the same Bun core over a per-launch bearer-token loopback API. The core owns SQLite, provider processes, git worktrees, and server-sent run events. A successful run is **not** the same as an accepted task: review and Owner acceptance are separate states.

`bun run build:cli` produces a standalone executable. Its embedded headless core returns `503 browser_runtime_unavailable` for new browser sessions. Use the desktop runtime for browser automation with the bundled Playwright and Chromium versions.

## AI provider compatibility

ForgeOrbit uses locally installed CLIs and their existing sign-ins. It does not bundle provider credentials. **Detection, authentication, model entitlement, quota, permission to launch, and a completed inference are separate facts** — a discovered CLI is not proof that unattended execution will work.

| Tool | Discovery and configuration | Execution in this preview |
| --- | --- | --- |
| **Claude Code** (`claude`) | Interactive tmux sessions, model/mode pickers, transcripts, follow-ups, subagent streams, slash/file references. | Manual tasks supported; managed mission execution remains behind Owner authorization and is **not verified live** in this preview. |
| **OpenAI Codex** (`codex`) | Structured turns, thread resume, model selection, `CODEX_HOME` binding, CLI version floors. | Adapter implemented; live provider execution unverified. Enable the environment before first use. |
| **Gemini CLI** (`gemini`) | Discovery, model catalog, and a structured tmux-backed turn adapter. | Adapter implemented; live provider execution unverified. |
| **Antigravity** (`agy`) | CLI discovery, local auth detection, manual harness/model flow, onboarding-state recognition. | Manual flow only; live execution unverified. |
| **fx** (`fx`) | Agent Client Protocol adapter, Gateway model discovery, rate-limit recovery. | Adapter implemented; live execution unverified. |
| **Cursor** (`cursor-agent`) | Manual task adapter with structured output and mode controls. | Isolated autonomous execution is blocked by the macOS sandbox conflict. Manual tasks remain subject to Cursor's own permissions and any `--force`/sandbox-disabled mode you select. |
| **DeepSeek DSH** | Installed-CLI detection and an optional custom manual harness. | **Detection is read-only and does not imply runnable agent execution.** Autonomous execution remains blocked; the installed CLI's headless profile needs a DeepSeek API key. |
| **Custom CLI** | Configurable executable, arguments, prompt delivery, and captured output. | Manual runs or captured output; behavior depends on the command you configure. |

The runtime contract and exact provider boundaries are documented in [Provider runtime](docs/architecture/provider-runtime.md).

## Download and install

### Public preview

The first experimental public preview is published:

- **Release:** [ForgeOrbit 1.0.3 — Public Preview](https://github.com/cbrwvy/forgeorbit/releases/tag/v1.0.3-preview.1)
- **Download:** [ForgeOrbit-1.0.3-preview.1-macos-arm64.zip](https://github.com/cbrwvy/forgeorbit/releases/download/v1.0.3-preview.1/ForgeOrbit-1.0.3-preview.1-macos-arm64.zip)
- **Checksums:** [SHA256SUMS.txt](https://github.com/cbrwvy/forgeorbit/releases/download/v1.0.3-preview.1/SHA256SUMS.txt)
- **Provenance:** [BUILD-PROVENANCE.txt](https://github.com/cbrwvy/forgeorbit/releases/download/v1.0.3-preview.1/BUILD-PROVENANCE.txt), [forgeorbit-provenance.json](https://github.com/cbrwvy/forgeorbit/releases/download/v1.0.3-preview.1/forgeorbit-provenance.json), and [forgeorbit-artifact-manifest.json](https://github.com/cbrwvy/forgeorbit/releases/download/v1.0.3-preview.1/forgeorbit-artifact-manifest.json)
- **GitHub Packages (OCI):** [`ghcr.io/cbrwvy/forgeorbit:1.0.3-preview.1`](https://github.com/cbrwvy/forgeorbit/pkgs/container/forgeorbit) — digest `sha256:246303bdfb0fb4a99aace489a6cc24ef8980d0b609d32ac9e145957ee197c684`
- **Release notes:** [docs/releases/v1.0.3-preview.1.md](docs/releases/v1.0.3-preview.1.md)

The GitHub Release is authoritative; the public OCI artifact mirrors the same verified ZIP, checksums, and provenance. Retrieve it with [ORAS](https://oras.land):

```bash
oras pull ghcr.io/cbrwvy/forgeorbit:1.0.3-preview.1 -o forgeorbit-preview
cd forgeorbit-preview/build/preview-assets
shasum -a 256 -c SHA256SUMS.txt
```

### Supported platform

- macOS on Apple Silicon (`arm64`).
- The bundle's minimum deployment target is macOS 14.0. It is built and validated on the maintainer's Apple Silicon Mac running macOS 27.2.1; a minimum deployment target is **not** macOS 14 testing.
- Other platforms are not built or tested.
- At least one supported AI CLI is optional for exploring the UI; live execution depends on the provider.

### Install

1. Download [ForgeOrbit-1.0.3-preview.1-macos-arm64.zip](https://github.com/cbrwvy/forgeorbit/releases/download/v1.0.3-preview.1/ForgeOrbit-1.0.3-preview.1-macos-arm64.zip) and `SHA256SUMS.txt` from the release.
2. Verify the archive before opening it:

   ```bash
   shasum -a 256 -c SHA256SUMS.txt
   ```

3. Extract the ZIP and move `ForgeOrbit.app` to a location you control (for example, `~/Applications`).
4. Open the app. On first launch, choose or create a local profile.

### Signing, Gatekeeper, and notarization

This preview is **ad-hoc signed**. It has no Apple Developer ID signature and is **not notarized**. The SHA-256 checksums and provenance let you verify the downloaded bytes, but they do not establish an Apple-verified publisher.

macOS may therefore show a Gatekeeper warning such as *“ForgeOrbit cannot be opened because the developer cannot be verified.”* The supported way to open a specific app you have independently verified is:

1. Try to open ForgeOrbit once.
2. Open **System Settings → Privacy & Security**.
3. In the Security section, click **Open Anyway** for ForgeOrbit and confirm.

Do **not** disable Gatekeeper, System Integrity Protection, or TCC globally, and do not remove quarantine attributes from unrelated software. Never bypass a warning for a build whose checksum and provenance you have not verified.

### Owner Trust in this preview

Owner Trust requires a build signed by the Owner's pinned local certificate and a Secure Enclave–backed authentication. The public preview is ad-hoc signed, so it is classified as an **unestablished** application identity. High-trust capabilities that depend on Owner Trust **fail closed**: they do not silently downgrade to a bearer token, an `approved: true` field, or a model-generated statement. This is intentional. The app remains usable for local exploration, board management, and non-privileged workflows.

## Quick start from source

### Prerequisites

- macOS on Apple Silicon (`arm64`).
- [Bun](https://bun.sh) ≥ 1.3.5.
- Git and Xcode Command Line Tools (`swiftc` / `clang`).
- `tmux` (a portable copy is prepared during the build).
- Optional: at least one supported AI CLI installed and signed in locally.

### Clone and install

Prepare the [verified Electrobun 2.0.8 SDK](docs/electrobun.md) and export `FORGEORBIT_SDK_ROOT` before running these commands. TypeScript and Vite require the generated devkit. Keep the native model runtime and browser prerequisites separate from the frozen package install.

```bash
git clone https://github.com/cbrwvy/forgeorbit.git
cd forgeorbit
bun --no-env-file install --frozen-lockfile --ignore-scripts
bun run sdk:prepare
```

### Run the development webview

```bash
scripts/dev-headless.sh start
# The script prints the local URL.
# When finished:
scripts/dev-headless.sh stop
```

Development mode uses a separate data directory (`~/.agetor-dev`) and API port (`4318`). Use synthetic projects and test tasks. See [Contributing](CONTRIBUTING.md).

For native development, [prepare the watch inputs](docs/electrobun.md#native-development) before running `bun run dev` or `bun run dev:hmr`. Both launch an app with the production bundle identifier. Use [ephemeral QA](docs/electrobun.md#ephemeral-qa-and-local-packaging) for isolated checks.

### Verify types, copy, and tests

```bash
bun run typecheck
bun scripts/audit-i18n.ts
bun run test:smoke        # fast security/data-integrity sanity tier
bun run test:core         # feature tier
```

The full suite is intentionally expensive and is not required for every change. The risk-based tiers and their measured budgets are documented in [docs/testing-tiers.md](docs/testing-tiers.md).

### Build a local app bundle

First [restore the verified native dependencies](docs/electrobun.md#native-inputs). The frozen install skips Sharp's install script. The model command below needs the arm64 Sharp binding and libvips even for text embeddings.

The Chromium and model preparation commands may download files. Skip them if the matching `vendor/chromium` and model cache are already staged. The isolated build cannot use your personal caches.

```bash
bunx playwright install chromium
bun run vendor:browser
bun --no-env-file -e 'import { pipeline } from "@xenova/transformers"; await pipeline("feature-extraction", "Xenova/paraphrase-multilingual-MiniLM-L12-v2");'
```

The personal ad-hoc build uses the production identifier `app.forgeorbit`. Keep the resulting bundle separate from the installed app.

```bash
bun run build:local
bun --no-env-file scripts/verify-provenance.ts build/local/ForgeOrbit.app build/local
```

For an explicitly approved **clean-source public preview** build (ad-hoc signed, `sourceDirty: false`):

```bash
bun run build:preview
bun --no-env-file scripts/verify-provenance.ts build/preview/ForgeOrbit.app build/preview
```

`build:preview` clones the committed revision into a temporary capsule, copies only gitignored build prerequisites, and refuses to build from dirty build inputs. Personal installation and Owner signing remain separate. See [Release versioning](docs/release-versioning.md).

## Architecture

```text
┌──────────────────────────────────────────────────────────────┐
│ Electrobun native webview                                    │
│ React + Tailwind + dnd-kit + React Flow + xterm.js           │
└───────────────────────────────┬──────────────────────────────┘
                                │ loopback HTTP + SSE + bearer token
┌───────────────────────────────▼──────────────────────────────┐
│ Bun main process                                             │
│ SQLite · orchestrator · provider adapters · git worktrees    │
│ pipelines · scheduler · Brain index · local API              │
└───────────────────────────────┬──────────────────────────────┘
                                │ child processes / tmux
┌───────────────────────────────▼──────────────────────────────┐
│ Claude Code · Codex · Gemini · Antigravity · Cursor · fx ·   │
│ custom CLI harnesses                                          │
└──────────────────────────────────────────────────────────────┘
```

- `src/bun/` — Electrobun main process: SQLite store, orchestration, provider adapters, pipelines, scheduler, local API, security boundaries.
- `src/mainview/` — React webview: board, run panel, pipelines, Head of PM, analytics, settings.
- `src/shared/` — process-neutral contracts and pure logic used by both sides.
- `src/cli/` — `forgeorbit` and backward-compatible `agetor` commands, including a headless core mode.
- `docs/` — subsystem architecture, plans, testing tiers, release contract, and the [feature catalog](docs/FEATURES.md).

More detail: [CLAUDE.md](./CLAUDE.md) (engineering invariants and process model), [docs/architecture/](./docs/architecture), [docs/release-versioning.md](docs/release-versioning.md).

## Experimental status

This is the **first experimental public preview** of ForgeOrbit. The Owner has explicitly authorized this specific public binary distribution without Apple Developer Program membership, Developer ID signing, or notarization. That authorization applies to this preview and does not turn ForgeOrbit into a generally available product.

What has been verified for this preview is recorded in the release notes and its build provenance: a clean committed source revision, ad-hoc bundle sealing, archive integrity, checksum verification, fresh synthetic-profile startup and persistence, truthful provider discovery, and fail-closed authorization boundaries. What has **not** been verified is equally important:

- The complete end-to-end suite has not passed in full. The latest full-E2E run was partial, with failures classified as test-infrastructure/load and stale-presentation issues; they are documented rather than hidden.
- Live provider execution has not been verified end to end.
- Notarization, Developer ID distribution, App Store distribution, and automatic updates are not part of this preview.
- Owner Trust is unavailable and fails closed.

## Current limitations

- **macOS Apple Silicon only.** Other platforms are not built or tested.
- **Ad-hoc signed and not notarized.** Gatekeeper may warn; the app has no Apple-verified publisher identity.
- **Owner Trust is unavailable.** The public preview cannot complete Secure Enclave–backed Owner authorization. High-trust actions that require it fail closed.
- **Live provider execution is unverified.** Provider adapters exist, but a discovered CLI does not guarantee unattended execution, entitlement, quota, or compatibility.
- **Cursor and DeepSeek execution remain blocked** by design until their sandbox and containment blockers are resolved. DeepSeek detection is informational only.
- **Remote deployment execution is blocked by default.** Infrastructure records, staging preflight/dry-run adapters, and review-only handoff packets exist, but real remote execution is intentionally fail-closed.
- **Automatic updates are disabled.** This preview does not update itself.
- **Self-improvement is not model training.** It versions instruction and skill text, evaluates it against frozen fixtures, and requires policy authorization. It does not change model weights, provider quotas, or Owner permissions.
- **Some evidence stays Unknown.** Missing quota, cost, subscription usage, and provider identity are not converted to zero or invented.
- **No commercial support or SLA.** ForgeOrbit is a single-maintainer experimental project.
- **Local data is your responsibility.** Back up profiles and repositories before experimenting. Do not use the preview for irreplaceable production work.

## Roadmap

The roadmap is directional, not a promise of dates or delivery:

1. **Preview stabilization** — finish triaging the full E2E inventory, reduce host-load flakiness, and keep the security/data-integrity tiers green.
2. **Verifiable public distribution** — evaluate a repeatable signing and notarization path (which requires an Apple Developer Program membership), or document a durable trust model for ad-hoc previews.
3. **Live provider acceptance** — complete end-to-end acceptance for the supported providers on a clean machine, with truthful quota and identity evidence.
4. **Provider containment** — resolve the Cursor nested-sandbox and DeepSeek filesystem-containment blockers rather than bypassing them.
5. **Company OS depth** — stronger initiative tracking, cross-project dependency planning, and clearer Owner decision surfaces.
6. **Accessibility and internationalization** — continue English/Russian coverage, keyboard navigation, reduced motion, and theme quality.
7. **Performance and scale** — large databases, many projects, and long-running sessions without blocking the UI.

## Contributing

ForgeOrbit is developed directly on `main` with a local-only validation workflow. GitHub Actions are not used for build, test, signing, or publication.

- Read [CONTRIBUTING.md](CONTRIBUTING.md) for local checks, test tiers, and the contribution workflow.
- Read [AGENTS.md](AGENTS.md) for the normative development, privacy, and release constraints.
- Security reports: see [SECURITY.md](SECURITY.md). Please do not open a public issue for a suspected vulnerability.
- Never commit secrets, personal paths, real provider profiles, Owner Trust receipts, private keys, SQLite databases, or private QA artifacts.

## Acknowledgements and license

- **Origin:** ForgeOrbit is based on the open-source [Agetor](https://github.com/alamops/agetor) project, originally created by [Alamo Saravali](https://github.com/alamops), under the MIT License. The original copyright notice is preserved in [LICENSE](./LICENSE) and [NOTICE.md](./NOTICE.md).
- **Vendored role catalog:** `resources/agent-catalog/agency-agents/` is vendored from [msitarzewski/agency-agents](https://github.com/msitarzewski/agency-agents) under the MIT License (`Copyright (c) 2025 AgentLand Contributors`). The original `LICENSE` and `PROVENANCE.md` are preserved verbatim inside that directory.
- **Third-party components:** Electrobun runtime, Bun, React, Tailwind CSS, dnd-kit, React Flow, xterm.js, tmux, Chromium for Testing, Playwright, and the packaged multilingual embedding model. See [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md) and [NOTICE.md](./NOTICE.md).
- Built with [Electrobun](https://github.com/blackboardsh/electrobun), [Bun](https://bun.sh), [React](https://react.dev), [Tailwind CSS](https://tailwindcss.com), [dnd-kit](https://dndkit.com), [React Flow](https://reactflow.dev), [xterm.js](https://xtermjs.org), and [tmux](https://github.com/tmux/tmux).

ForgeOrbit is licensed under the [MIT License](./LICENSE) — © 2026 ForgeOrbit contributors · Original work © 2026 Alamo Saravali.

---

<p align="center"><sub>Your agents. One orbit. Built locally, reviewed by a human.</sub></p>
