# Contributing to ForgeOrbit

ForgeOrbit is an MIT-licensed, local-first macOS project maintained primarily for personal use. The source is available for inspection, experimentation and self-building. Feedback and concrete reproducible bug reports are useful; external changes and support are not guaranteed.

## Before starting

Use macOS on Apple Silicon, Bun 1.3.5 or later, Git, Xcode Command Line Tools and tmux. Provider-specific CLI authentication is only needed when exercising that provider. [Repository rules](AGENTS.md) · [Engineering guide](CLAUDE.md) · [Local release contract](docs/release-versioning.md)

## Local development

Prepare the [verified Electrobun 2.0.8 SDK](docs/electrobun.md) and export `FORGEORBIT_SDK_ROOT` before running these commands. TypeScript and Vite require the generated devkit. Keep the native model runtime and browser prerequisites separate from the frozen package install.

```sh
bun --no-env-file install --frozen-lockfile --ignore-scripts
bun run sdk:prepare
scripts/dev-headless.sh start
```

Use the printed URL and synthetic repositories and tasks. Treat the URL as private because it contains the development API token. Stop both processes with `scripts/dev-headless.sh stop`.

## Validation

Match validation effort to the change; do not run the full suite for every edit. The risk-based tiers are documented in [docs/testing-tiers.md](docs/testing-tiers.md).

```sh
bun run typecheck
bun scripts/audit-i18n.ts
bun run test:smoke        # documentation/small changes: static checks + smoke
bun run test:core         # feature changes: targeted tests + core
```

The Bun suite includes backend integration tests. Playwright uses an isolated core per worker with fake provider drivers. Install Chromium and select specs that cover the changed behavior.

```bash
bunx playwright install chromium
bun node_modules/@playwright/test/cli.js test e2e/m3-navigation.spec.ts e2e/emergency-stop.spec.ts
```

Record commands, exit codes, failures and unverified scenarios. For packaged-window changes, use the separate QA identity and a disposable profile. [Local build instructions](README.md#build-a-local-app-bundle) · [Public preview build](README.md#quick-start-from-source) · [QA packaging contract](docs/release-versioning.md#personal-macos-installation)

## Changes and reports

Keep changes small, preserve existing security and authorization boundaries, and update relevant documentation. The maintainer develops directly on main; no force-push or public release is part of the local development workflow. An experimental public preview is published only by explicit Owner instruction after clean-source build and acceptance; it is not an automatic release. If proposing changes externally, discuss the intended scope before assuming a contribution will be accepted.

For a non-security bug, use [GitHub Issues](https://github.com/cbrwvy/forgeorbit/issues) if available. Include the commit SHA, macOS version, Apple Silicon model, Bun version, relevant provider CLI version (if applicable), reproduction steps, expected and actual behavior, and sanitized evidence.

Never publish credentials, private account data, real project identifiers, local QA artifacts, signing material or personal configuration. See [SECURITY.md](SECURITY.md) and [AGENTS.md](AGENTS.md). Preserve upstream and vendored license notices.
