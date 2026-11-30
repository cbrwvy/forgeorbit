# GitHub Packages (GHCR) mirror — publication instructions

The `v1.0.3-preview.1` GitHub Release is published and independently valid. The
OCI mirror at `ghcr.io/cbrwvy/forgeorbit:1.0.3-preview.1` was **not** published
because the currently authorized GitHub CLI token has `read:packages` but not
`write:packages`:

```
denied: permission_denied: The token provided does not match expected scopes.
```

No package was created. This document records the exact Owner action needed to
complete the mirror later. It does not authorize changing repository history or
replacing the release assets.

## 1. Grant package-write permission

Use an interactive terminal as the Owner:

```bash
gh auth refresh -h github.com -s write:packages,read:packages
gh auth status
```

Alternatively, create a classic personal access token with `repo`,
`read:packages`, and `write:packages`, then authenticate ORAS with it. Do not
paste a token into a shell history, a Git file, or a public issue.

## 2. Authenticate ORAS to GHCR

Install ORAS 1.4.0 or newer (`brew install oras`, or the official release
archive), then:

```bash
printf '%s' "$(gh auth token)" | oras login ghcr.io -u cbrwvy --password-stdin
```

## 3. Push the verified assets

Run from the repository root after `bun run build:preview` and
`bun run package:preview`:

```bash
oras push ghcr.io/cbrwvy/forgeorbit:1.0.3-preview.1 \
  --artifact-type application/vnd.forgeorbit.preview.v1+json \
  --annotation "org.opencontainers.image.source=https://github.com/cbrwvy/forgeorbit" \
  --annotation "org.opencontainers.image.version=1.0.3-preview.1" \
  --annotation "org.opencontainers.image.licenses=MIT" \
  --annotation "org.opencontainers.image.revision=2e25e044c2d6be5d523a25a71c382884e3e31541" \
  --annotation "org.opencontainers.image.title=ForgeOrbit 1.0.3 Public Preview" \
  --annotation "org.opencontainers.image.description=Ad-hoc-signed macOS Apple Silicon experimental preview of ForgeOrbit, a local-first AI company OS and multi-agent orchestration workspace." \
  --annotation "org.opencontainers.image.created=2026-11-30T11:27:07Z" \
  "build/preview-assets/ForgeOrbit-1.0.3-preview.1-macos-arm64.zip:application/zip" \
  "build/preview-assets/SHA256SUMS.txt:text/plain" \
  "build/preview-assets/BUILD-PROVENANCE.txt:text/plain" \
  "build/preview-assets/forgeorbit-provenance.json:application/json" \
  "build/preview-assets/forgeorbit-artifact-manifest.json:application/json"
```

## 4. Make the package public and link the repository

Try the API first (the endpoint may not be available for every account/package
type):

```bash
gh api --method PATCH /user/packages/container/forgeorbit/visibility \
  -f visibility=public
```

If that returns 404/403, use the package settings page:

- <https://github.com/users/cbrwvy/packages/container/forgeorbit/settings>
- **Danger Zone → Change visibility → Public**
- Use the repository-access/link control on the same settings page to connect
  the package to `cbrwvy/forgeorbit` (wording varies by GitHub UI).

A public GHCR package is anonymously readable; package publication does not
change the GitHub Release.

## 5. Verify public download

Use a clean Docker/ORAS config directory so no cached credential is involved:

```bash
DOCKER_CONFIG="$(mktemp -d)" oras pull ghcr.io/cbrwvy/forgeorbit:1.0.3-preview.1 -o /tmp/forgeorbit-ghcr
cd /tmp/forgeorbit-ghcr
shasum -a 256 -c SHA256SUMS.txt
```

Expected SHA-256:

```
3028bf23433574b1a14ac9ab8c813e8e11dab288f82bd75342223d401ad33681  ForgeOrbit-1.0.3-preview.1-macos-arm64.zip
```

Also verify the manifest annotations and the presence of all five files:

```bash
oras manifest fetch ghcr.io/cbrwvy/forgeorbit:1.0.3-preview.1 | jq .
```

## Relationship to the GitHub Release

The GitHub Release at
<https://github.com/cbrwvy/forgeorbit/releases/tag/v1.0.3-preview.1> is the
authoritative distribution. A failed or delayed GHCR publication must not block
or invalidate it, and the release assets must not be replaced to work around a
package-scope problem.
