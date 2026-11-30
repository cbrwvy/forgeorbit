# GitHub Packages (GHCR) publication record

**Status: published and verified.**

The `v1.0.3-preview.1` GitHub Release and its public OCI mirror contain the same
verified assets.

- **Package:** <https://github.com/cbrwvy/forgeorbit/pkgs/container/forgeorbit>
- **Reference:** `ghcr.io/cbrwvy/forgeorbit:1.0.3-preview.1`
- **Digest:** `sha256:246303bdfb0fb4a99aace489a6cc24ef8980d0b609d32ac9e145957ee197c684`
- **Visibility:** public
- **Repository link:** `cbrwvy/forgeorbit`
- **Artifact type:** `application/vnd.forgeorbit.preview.v1+json`

## Published layers

| File | Media type | Size |
| --- | --- | ---: |
| `ForgeOrbit-1.0.3-preview.1-macos-arm64.zip` | `application/zip` | 370,756,870 |
| `SHA256SUMS.txt` | `text/plain` | 109 |
| `BUILD-PROVENANCE.txt` | `text/plain` | 857 |
| `forgeorbit-provenance.json` | `application/json` | 830 |
| `forgeorbit-artifact-manifest.json` | `application/json` | 1,569,411 |

Manifest annotations record the source repository, version, MIT license,
revision `2e25e044c2d6be5d523a25a71c382884e3e31541`, title, description, and
creation time. The ZIP layer digest equals the archive SHA-256
`3028bf23433574b1a14ac9ab8c813e8e11dab288f82bd75342223d401ad33681`.

## Anonymous verification

The public package was pulled with a clean ORAS config directory (no cached
credentials):

```bash
oras pull ghcr.io/cbrwvy/forgeorbit:1.0.3-preview.1 -o forgeorbit-preview
cd forgeorbit-preview/build/preview-assets
shasum -a 256 -c SHA256SUMS.txt
```

Result: **PASS** — the downloaded ZIP matched the GitHub Release SHA-256.

## Reproduction procedure

The Owner's GitHub CLI token must have package-write permission:

```bash
gh auth refresh -h github.com -s write:packages,read:packages
printf '%s' "$(gh auth token)" | oras login ghcr.io -u cbrwvy --password-stdin
```

Push from the repository root after a verified preview package exists:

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

GitHub does not expose a REST or GraphQL endpoint for container-package
visibility. After the first push, an Owner with package admin permission opens:

<https://github.com/users/cbrwvy/packages/container/forgeorbit/settings>

and uses **Danger Zone → Change visibility → Public**. Repository linking is
automatic when the package name matches the repository and the
`org.opencontainers.image.source` annotation is present; verify the link on the
package page.

## Relationship to the GitHub Release

The GitHub Release at
<https://github.com/cbrwvy/forgeorbit/releases/tag/v1.0.3-preview.1> remains
authoritative. The OCI artifact mirrors the same bytes and provenance. Neither
publication replaces the other, and neither changes the installed personal app
or Owner Trust.
