# Development notes

This file records meaningful source changes and known limitations. It is not a public release announcement, build verification receipt or promise of a release schedule.

## Unreleased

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
