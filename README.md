<div align="center">

<img src="src/assets/forgeorbit-icon.png" alt="ForgeOrbit" width="96" height="96" />

# ForgeOrbit — Personal AI Company Operating System for macOS

**Your agents. One orbit.**

A local-first macOS (Apple Silicon) desktop application and CLI built with [Electrobun](https://github.com/blackboardsh/electrobun), [Bun](https://bun.sh), and React for orchestrating AI coding agents across multiple projects.

[![Platform](https://img.shields.io/badge/macOS-Apple%20Silicon-111?style=flat-square&logo=apple&logoColor=white)](#building-from-source)
[![License: MIT](https://img.shields.io/github/license/cbrwvy/forgeorbit?style=flat-square&color=blue)](./LICENSE)
[![Built with Bun](https://img.shields.io/badge/built%20with-Bun-fbf0df?style=flat-square&logo=bun&logoColor=000)](https://bun.sh)

</div>

---

## Why ForgeOrbit?

Coding agents are useful individually, but coordinating tasks, context, review and permissions across multiple repositories can be difficult. ForgeOrbit brings these activities together in a local-first workspace, using existing coding-agent CLIs rather than requiring a proprietary orchestration service.

- **Coordinate:** plan and track work across projects with a shared task board and role-based agents.
- **Verify:** inspect changes, run tests and use independent review before accepting work.
- **Stay in control:** keep local profiles and project state on the Mac, with explicit approval boundaries and an emergency stop.

> [!IMPORTANT]
> **Project status:** ForgeOrbit is actively developed for the maintainer's personal use on macOS Apple Silicon. The MIT-licensed source is available for inspection, experimentation and local builds. External adoption and broad platform compatibility have not been established. There are no official public installers, signed or notarized public releases, automatic updates or commercial support guarantees.

[Quick start](#building-from-source) · [AI providers](#ai-providers) · [Claude Code integration](#claude-code-integration) · [Architecture](#architecture--documentation) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Development notes](CHANGELOG.md)

## Screenshots

### Dashboard

![ForgeOrbit Home with sample projects, work awaiting review, and Emergency Stop](docs/screenshots/home.png)

### Project Kanban

![ForgeOrbit project board with Backlog, Inbox, Ready, Running, Blocked, Review and Done columns, assigned agents, priorities and execution status](docs/screenshots/kanban.png)

The dark-mode views use sample projects, tasks and agent profiles. [Agent profiles](docs/screenshots/agents.png) · [Provider settings](docs/screenshots/providers.png) · [Pipeline editor](docs/screenshots/pipelines.png) · [Execution plans](docs/screenshots/execution-plans.png)

## Core Capabilities

### Company & Autonomous Delivery
- **AI company management** — organize workspaces, projects, roles, policies, and reusable agent teams inside one local-first control plane.
- **Head of PM** — portfolio-level planning, initiative decomposition, cross-project prioritization, and escalation to the Owner.
- **Project teams** — role-based specialists from a vendored catalog, with project scopes and task assignments.
- **Autonomous software development** — isolated per-task `git worktree` execution, live structured transcripts, follow-ups, slash/file autocomplete, and visual Agent Pipelines.
- **Independent code review** — separate QC / reviewer passes with diff inspection, evidence checks, and explicit Owner acceptance (`Done` remains a manual Owner action).
- **Project verification** — record test commands and inspect their results before review handoff.

### Planning, Board & Execution Control
- **Kanban** — dedicated Backlog, Inbox, Ready, Running, Blocked, Review and Done columns with live run panels and built-in terminals.
- **Task urgency** — five levels from Minimal to Critical, with persistent ordering within each level.
- **Drag-and-drop ordering** — manual board ranking persisted across sessions.
- **Smart execution queue** — dependency-aware dispatch respecting urgency, board order, and concurrency limits.
- **UTC task scheduling** — schedule tasks for future UTC availability with local-time preview.
- **Recurring tasks** — configurable recurrence schedules with overlap prevention, missed-occurrence policies, and manual-first submission defaults.
- **Multi-project orchestration** — manage multiple repositories, project clusters, and environment profiles from a single app.

### Providers, Knowledge & Observability
- **Multiple AI providers** — discover local CLIs, choose a harness and model, and see provider-specific account and execution status.
- **AI service status indicators** — compact top-bar service badges for connected providers with traffic-light quota/availability status and click-to-inspect details.
- **Brain and knowledge management** — local project knowledge indexing, memory scopes, and contextual retrieval.
- **Analytics** — local token, run, cost, quota, and forecast views derived from recorded sessions.
- **Computer workflows** — guarded browser (Playwright Chromium) and macOS Accessibility automation with single-turn Owner grants.

### Safety, Governance & Recovery
- **Owner Trust** — macOS Secure Enclave & LocalAuthentication proof architecture for high-trust local actions, pinned to a local signing identity (see [`docs/architecture/owner-trust.md`](./docs/architecture/owner-trust.md) and [`docs/owner-signing-setup.md`](./docs/owner-signing-setup.md)).
- **Emergency Stop** — immediate stop control to halt active runs and pause dispatch.
- **Backup and restore** — portable profile snapshot export, preview, integrity verification, and project relinking (credentials excluded).

---

## AI providers

ForgeOrbit uses locally installed tools and their existing logins. Availability, account registration, model entitlement, quota and permission to launch are separate checks.

| Tool | Implemented integration |
| --- | --- |
| Claude Code (`claude`) | Interactive tmux sessions, task transcripts and follow-ups. A managed launch requires the applicable account and Owner approval. |
| OpenAI Codex (`codex`) | Structured turns with thread resume, model selection and account-directory binding. Enable the environment before first use. |
| Google Antigravity (`agy`) | CLI discovery, local auth detection and a manual harness/model flow. |
| Gemini CLI (`gemini`) | CLI discovery and a structured, tmux-backed turn adapter. |
| fx (`fx`) | Agent Client Protocol adapter and Gateway model discovery. The Gateway account represents the routing service. |
| Cursor (`cursor-agent`) | Manual task adapter with structured output. Isolated autonomous execution is blocked by the macOS sandbox conflict. |
| DeepSeek DSH | Installed-CLI detection plus an optional custom manual harness. The installed CLI's `headless` profile needs a DeepSeek API key; autonomous provider-runtime execution remains blocked. |
| Custom CLI | Configurable executable, arguments and prompt delivery for manual runs or captured output. |

Managed mission execution has narrower eligibility than the manual task interface. The runtime contract describes the recorded and authorized paths and their account boundaries. [Provider runtime](docs/architecture/provider-runtime.md)

### Claude Code integration

1. Install Claude Code and sign in through its official CLI. In Terminal, run `claude --version` and `claude auth status` to check the executable and current login. [Claude Code setup](https://code.claude.com/docs/en/setup)
2. In ForgeOrbit, open **Settings → AI providers and accounts** and check the Claude Code connection and account. Use the intended registered profile when prompted. [Personal configuration](docs/personal-configuration.md)
3. Create a task in a project, select Claude Code and an available model, and review the permission mode and any Owner approval before starting. Open the task to follow its transcript or stop the current turn.

Claude Code follows its own model entitlements, permission prompts and usage limits. A separate `CLAUDE_CONFIG_DIR` can select a configuration, while HOME and macOS Keychain access remain shared. Missing quota is shown as Unknown. [Owner Trust](docs/architecture/owner-trust.md)

## Known Limitations & Unverified Boundaries

ForgeOrbit is deliberately conservative about safety claims:

- **macOS Apple Silicon only.** Other platforms are not built or tested.
- **Provider execution varies by CLI.** Detecting a provider or credential on disk does not guarantee unattended execution support. In particular, **DeepSeek detection is read-only / informational and does not imply runnable DeepSeek agent execution**.
- **Remote deployment execution is blocked by default.** Staging deployment workflows support configurable external staging preflight/dry-run adapters and review-only manual handoff packets, while real remote deployment execution remains intentionally fail-closed (see [`docs/FO-DEPLOY04-trusted-owner-authorization.md`](./docs/FO-DEPLOY04-trusted-owner-authorization.md)).
- **Local profile and disabled updates.** Project and run state are stored on the Mac. Configured AI tools can send prompts and task material to their services. Personal builds have automatic updates disabled.

---

## Building from Source

### Prerequisites
- macOS on Apple Silicon (`arm64`)
- [Bun](https://bun.sh) ≥ 1.3.5
- Git, Xcode Command Line Tools (`swiftc` / `clang`), and `tmux`
- At least one supported AI CLI installed and logged in locally (optional for offline UI exploration)

### Clone & Install
```bash
git clone https://github.com/cbrwvy/forgeorbit.git
cd forgeorbit
bun install --frozen-lockfile
```

### Run Locally (Development Mode)

Open the development webview in a browser using the local headless core. Use the URL printed by the script.
```bash
scripts/dev-headless.sh start
# When finished:
scripts/dev-headless.sh stop
```
Development mode uses a separate data directory (`~/.agetor-dev`) and API port (`4318`). Use synthetic projects for testing. [Local validation workflow](CONTRIBUTING.md)

### Verify Types, i18n & Tests
```bash
bun run typecheck
bun scripts/audit-i18n.ts
bun test --isolate
```

### Build a Local macOS App Bundle (Unsigned / Ad-hoc)
On the first build, initialize the pinned Electrobun CLI, install the Playwright browser, and cache the Brain embedding model. The local builder prepares the pinned vendor helpers in an isolated build directory.
```bash
./node_modules/.bin/electrobun --version
bunx playwright install chromium
bun -e 'import { pipeline } from "@xenova/transformers"; await pipeline("feature-extraction", "Xenova/paraphrase-multilingual-MiniLM-L12-v2");'
bun run build:local
bun --no-env-file scripts/verify-provenance.ts build/local/ForgeOrbit.app build/local
```
The output is an ad-hoc sealed `build/local/ForgeOrbit.app` with bundled views, the `app.forgeorbit` identity, disabled updates and detached manifest and provenance receipts. Personal installation uses the separate Owner signing and recovery procedure. [Build contract](docs/release-versioning.md) · [Update and rollback checklist](docs/personal-update-checklist.md)

---

## Architecture & Documentation

An Electrobun native webview hosts the React frontend in `src/mainview/`. The Bun process in `src/bun/` owns SQLite, the loopback HTTP API, provider processes and server-sent run events. The CLI in `src/cli/` talks to the same core. Shared types and contracts live in `src/shared/`.

- [`CLAUDE.md`](./CLAUDE.md) — detailed architecture, process model (`src/bun/`, `src/mainview/`, `src/shared/`, `src/cli/`), SQLite migrations, and engineering invariants.
- [`docs/architecture/`](./docs/architecture) — subsystem design specifications (Owner Trust, activity journal, quota sources, catalog integration, i18n).
- [`docs/plans/`](./docs/plans) — feature design notes.
- [`docs/release-versioning.md`](./docs/release-versioning.md) — local build, versioning, and provenance contract.

---

## Development and feedback

This repository follows a local-only build and verification workflow. GitHub Actions are not required or configured as part of the project policy. Build and test commands above are instructions, not a claim that every environment or current commit has passed validation.

Current development priorities are provider-specific readiness and quota evidence, the project planning workflow, and repeatable personal updates with profile recovery. The [product vision](docs/PRODUCT_VISION.md) records longer-term goals.

- [Contributing and local checks](CONTRIBUTING.md)
- [Security and responsible reporting](SECURITY.md)
- [Development notes](CHANGELOG.md)
- [Local release and recovery contract](docs/release-versioning.md)

## Acknowledgements & License

- **Origin:** ForgeOrbit is based on the open-source [Agetor](https://github.com/alamops/agetor) project originally created by [Alamo Saravali](https://github.com/alamops) under the MIT License.
- **Vendored Role Catalog:** `resources/agent-catalog/agency-agents/` is vendored from [msitarzewski/agency-agents](https://github.com/msitarzewski/agency-agents) under the MIT License (`Copyright (c) 2025 AgentLand Contributors`); original [`LICENSE`](./resources/agent-catalog/agency-agents/LICENSE) and [`PROVENANCE.md`](./resources/agent-catalog/agency-agents/PROVENANCE.md) are preserved verbatim.
- Built with [Electrobun](https://github.com/blackboardsh/electrobun), [Bun](https://bun.sh), [React](https://react.dev), [Tailwind CSS](https://tailwindcss.com), [dnd-kit](https://dndkit.com), [React Flow](https://reactflow.dev), [xterm.js](https://xtermjs.org), and [tmux](https://github.com/tmux/tmux).

Licensed under the [MIT License](./LICENSE) — © 2026 ForgeOrbit contributors · Original work © 2026 Alamo Saravali.
