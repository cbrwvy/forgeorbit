# Development notes

This file records meaningful source changes and known limitations. It is not a public release announcement, build verification receipt or promise of a release schedule.

## 2026-11-30 — 1.0.3 public preview preparation

- Add the first explicitly authorized experimental public preview workflow: `bun run build:preview` clones the clean committed revision, records `sourceDirty: false`, seals the bundle ad-hoc (no Owner certificate, Developer ID, or notarization), and refuses dirty lineage.
- Add preview packaging with a structure-preserving ZIP, SHA-256 checksums, and sanitized build provenance; publication remains manual.
- Restore canonical MIT license wording so GitHub can recognize the license; move upstream/third-party attribution into `NOTICE.md` and `THIRD_PARTY_NOTICES.md`.
- Rewrite the README as a public project presentation, add a detailed subsystem catalog in `docs/FEATURES.md`, and document the preview's experimental and restricted capabilities honestly.
- Preserve the installed personal app, Owner Trust, stable signing gates, disabled automatic updates, and local-only build/test policy.
- Published the GitHub prerelease `v1.0.3-preview.1` from clean source `2e25e04` with a verified ZIP, checksums, and provenance. Published the same verified artifacts as the public GHCR OCI package `ghcr.io/cbrwvy/forgeorbit:1.0.3-preview.1` (digest `sha256:246303bdfb0fb4a99aace489a6cc24ef8980d0b609d32ac9e145957ee197c684`), linked to the repository and verified anonymously.

## Unreleased

- Fix migration `155_custom_cli_harnesses` reaping every account↔harness binding (and its profile associations) through SQLite's `ON DELETE CASCADE` during the harness-table rebuild; the bindings are now saved and restored across it.
- Fix autonomous mission launches on the built-in Claude harness failing before the provider contract could decide, and gated `review-without-observed-test` workflows parking forever without launching their reviewer.
- Fix a detached spawn continuation appending run events after its task was deleted (an unhandled foreign-key error), and a clone-with-explain task being created in Backlog so its explainer never ran.
- Stabilize the automated suite: migrate admission and provider-profile fixtures, isolate GitHub identity, restore the electrobun platform payload locally, and update Playwright selectors to the current New Task, run panel, board card and topbar presentations.
- Fix pipeline parents in Backlog having no Run action, a cancelled pipeline step failing to retry, a stale Codex profile crashing the provider screen, and DeepSeek's auth heuristic treating unrelated desktop grants as an executable API key.
- Localize the remaining Owner authorization code and align the README screenshots with the current dashboard and seven-column board.
- Clarify the project's purpose, current scope and Claude Code integration in the README.
- Document local development, validation, feedback and responsible security reporting.
- Preserve the existing local-only build, signing, privacy and publication policy.
- Document `bun test --isolate` and the Bun-runtime Playwright command, which the suite requires.

## Recent source changes

- Head of PM gained conversation reset and can propose multiple Backlog tasks from workspace or project chat.
- Provider setup gained passive local sign-in detection and manual quota refresh. Antigravity recognizes its completed onboarding state.
- Kanban gained five-level urgency and persistent ordering. Project planning, execution controls and provider configuration have dedicated surfaces.

## Existing baseline

The source declares product version 1.0.3 in `package.json`. [Commit history](https://github.com/cbrwvy/forgeorbit/commits/main/) · [Release versioning](docs/release-versioning.md)

No new public release, binary distribution or successful build is implied by these notes.
