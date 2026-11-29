# Security policy

ForgeOrbit is a personal-use, open-source project. It does not provide a commercial support commitment, security SLA or guaranteed patch schedule.

## Reporting a vulnerability

Use [GitHub private vulnerability reporting](https://github.com/cbrwvy/forgeorbit/security/advisories/new) if it is enabled. If unavailable, use the maintainer's public contact channels to request a private reporting route without disclosing vulnerability details publicly. Use public issues only for non-sensitive bugs.

Include the affected commit, environment, expected security boundary, minimal reproduction with synthetic data, observed behavior, and suggested mitigation if known. Do not test against another person's data or accounts.

## Security boundaries

- Preserve explicit Owner approval and fail-closed authorization for sensitive actions.
- Treat CLI detection, account identity, quota observations and execution readiness as separate facts.
- Keep credentials, tokens, signing material, SQLite profiles and private configuration outside public Git.
- Use isolated development profiles and synthetic fixtures for tests. Do not disable macOS security protections.
- Keep local API bearer tokens private. The desktop API binds to loopback. Explicit wildcard binding in the headless core exposes a plain HTTP service and should be limited to a trusted environment.
- Remote deployment execution remains blocked by default as documented in the current deployment contract.

See [Owner Trust](docs/architecture/owner-trust.md), [personal configuration](docs/personal-configuration.md), [deployment authorization](docs/FO-DEPLOY04-trusted-owner-authorization.md) and [AGENTS.md](AGENTS.md) for implementation boundaries. Local signing and build provenance are described in [release versioning](docs/release-versioning.md).

Local-first storage is not a guarantee that external AI providers never receive data: configured tools can transmit the inputs required for their tasks. Review provider policies and task scope before using sensitive material.
