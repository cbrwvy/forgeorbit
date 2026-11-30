# NOTICE

ForgeOrbit — Your agents. One orbit.

Copyright (c) 2026 ForgeOrbit contributors

Portions copyright (c) 2026 Alamo Saravali, from the Agetor project.

## Origin and upstream attribution

ForgeOrbit is based on the open-source **Agetor** project:

- Repository: <https://github.com/alamops/agetor>
- Originally created by: Alamo Saravali (<https://github.com/alamops>)
- Upstream license: MIT
- Upstream copyright notice: `Copyright (c) 2026 Alamo Saravali`

The canonical MIT terms and both copyright notices are reproduced in the
repository's [LICENSE](./LICENSE). This NOTICE records origin and attribution;
it does not replace or limit the LICENSE.

Some internal names remain Agetor-compatible on purpose so that existing user
data continues to work: the `agetor` CLI alias, `AGETOR_*` environment
variables, and database filenames such as `agetor.sqlite`. These compatibility
names are not a claim that ForgeOrbit is the upstream project.

## Vendored role catalog

`resources/agent-catalog/agency-agents/` is vendored from
[msitarzewski/agency-agents](https://github.com/msitarzewski/agency-agents)
under the MIT License, `Copyright (c) 2025 AgentLand Contributors`.

The upstream license and provenance are preserved in place:

- [`resources/agent-catalog/agency-agents/LICENSE`](./resources/agent-catalog/agency-agents/LICENSE)
- [`resources/agent-catalog/agency-agents/PROVENANCE.md`](./resources/agent-catalog/agency-agents/PROVENANCE.md)

The vendored files are static role profiles and reference documents. They are
not executable code and do not grant permissions.

## Third-party components and services

ForgeOrbit bundles or depends on third-party software, including Electrobun,
Bun, React, Tailwind CSS, dnd-kit, React Flow, xterm.js, Playwright, Chromium
for Testing, tmux and its bundled libraries, `@xenova/transformers`, and the
multilingual embedding model. Their licenses and preserved notice locations are
listed in [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md).

ForgeOrbit interacts with third-party AI providers and git hosts through their
locally installed CLIs and public APIs. Those services, their terms, their
quotas, and their model entitlements are controlled by their respective
providers. ForgeOrbit does not grant or transfer any rights to them.

## No trademark grant

No license or notice in this repository grants permission to use the names,
logos, or trademarks of ForgeOrbit, Agetor, Apple, Anthropic, OpenAI, Google,
Cursor, DeepSeek, GitHub, or any other third party except as required for
accurate attribution and nominative reference.
