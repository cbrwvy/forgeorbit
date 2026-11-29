# Contributing to ForgeOrbit

ForgeOrbit is an MIT-licensed, local-first macOS project maintained primarily for personal use. The source is available for inspection, experimentation and self-building. Feedback and concrete reproducible bug reports are useful; external changes and support are not guaranteed.

## Before starting

Read [AGENTS.md](AGENTS.md), [CLAUDE.md](CLAUDE.md) and the [local release contract](docs/release-versioning.md). Use macOS on Apple Silicon, Bun 1.3.5 or later, Git, Xcode Command Line Tools and tmux. Provider-specific CLI authentication is only needed when exercising that provider.

## Local development

```sh
bun install
bun run dev:hmr
```

Development mode uses an isolated profile. Do not point a development or QA run at a real personal profile. Use synthetic repositories and task data for reproduction.

## Validation

```sh
bun run typecheck
bun scripts/audit-i18n.ts
bun test
```

Run relevant integration and end-to-end checks for the changed behavior. Record the actual commands, exit codes, limitations and any failures rather than claiming an unexecuted check passed. Native packaging follows [the local build instructions](README.md#build-a-local-macos-app-bundle-unsigned--ad-hoc). Builds do not publish releases or push commits.

## Changes and reports

Keep changes small, preserve existing security and authorization boundaries, and update relevant documentation. The maintainer develops directly on main; no force-push or public release is part of the local development workflow. If proposing changes externally, discuss the intended scope before assuming a contribution will be accepted.

For a non-security bug, use [GitHub Issues](https://github.com/cbrwvy/forgeorbit/issues) if available. Include the commit SHA, macOS version, Apple Silicon model, Bun version, relevant provider CLI version (if applicable), reproduction steps, expected and actual behavior, and sanitized evidence.

Never publish credentials, private account data, real project identifiers, local QA artifacts, signing material or personal configuration. See [SECURITY.md](SECURITY.md) and [AGENTS.md](AGENTS.md). Preserve upstream and vendored license notices.
