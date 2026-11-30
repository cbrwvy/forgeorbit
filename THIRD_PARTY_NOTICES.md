# Third-party notices

ForgeOrbit is distributed under the MIT License (see [LICENSE](./LICENSE)).
It also contains, links against, or bundles third-party software. This file
records the principal components and where their license texts are preserved.
It is an attribution summary, not a replacement for the license texts.

## Runtime and direct dependencies

| Component | License | Notes |
| --- | --- | --- |
| [Electrobun](https://github.com/blackboardsh/electrobun) | MIT | Native application framework; the packaged runtime includes its Bun/launcher pieces. |
| [Bun](https://bun.sh) | MIT | JavaScript/TypeScript runtime embedded in the macOS bundle. |
| [React](https://react.dev) / React DOM | MIT | Webview UI. |
| [Tailwind CSS](https://tailwindcss.com) | MIT | Styling; the build compiles the utility CSS. |
| [dnd-kit](https://dndkit.com) (`@dnd-kit/core`, `sortable`, `utilities`) | MIT | Board drag-and-drop. |
| [React Flow](https://reactflow.dev) (`@xyflow/react`) | MIT | Pipeline editor. |
| [xterm.js](https://xtermjs.org) (`@xterm/xterm`, `@xterm/addon-fit`) | MIT | Terminal rendering. |
| [Playwright](https://playwright.dev) / `playwright-core` | Apache-2.0 | Browser automation library and its notices. The bundled Chromium for Testing is a separate component below. |
| [Chromium for Testing](https://www.chromium.org/getting-involved/download-chromium/) | BSD-style Chromium license and third-party licenses | Bundled browser runtime used by guarded browser automation. Its own license/credits files are part of the Chromium distribution. |
| [tmux](https://github.com/tmux/tmux) | ISC | Terminal multiplexer used to host resumable agent sessions. |
| libevent | BSD-3-Clause | Bundled by the portable tmux build. |
| jemalloc | BSD-2-Clause | Bundled by the portable tmux build. |
| ncurses | MIT-style (X11) | Bundled by the portable tmux build. |
| utf8proc | MIT | Bundled by the portable tmux build. |
| [`@xenova/transformers`](https://github.com/xenova/transformers.js) | Apache-2.0 | Local embedding runtime. |
| [`Xenova/paraphrase-multilingual-MiniLM-L12-v2`](https://huggingface.co/Xenova/paraphrase-multilingual-MiniLM-L12-v2) | Apache-2.0 (model card) | Quantized multilingual embedding model packaged for local Brain search. |
| [`@clack/prompts`](https://github.com/bombshell-dev/clack) | MIT | CLI prompts. |
| [`@dagrejs/dagre`](https://github.com/dagrejs/dagre) | MIT | Pipeline graph layout. |
| [`@fontsource-variable/geist`](https://github.com/vercel/geist-font) | SIL Open Font License 1.1 | Bundled UI font. |
| [`@lobehub/icons`](https://github.com/lobehub/lobe-icons) | MIT | Provider/brand icons. |
| [`class-variance-authority`](https://github.com/joe-bell/cva) | Apache-2.0 | UI variant helper. |
| [`clsx`](https://github.com/lukeed/clsx) | MIT | Class name helper. |
| [`ignore`](https://github.com/kaelzhang/node-ignore) | MIT | `.gitignore` matching. |
| [`ink`](https://github.com/vadimdemedes/ink) / `ink-spinner` | MIT | Terminal UI. |
| [`lucide-react`](https://lucide.dev) | ISC | UI icons. |
| [`motion`](https://motion.dev) | MIT | UI animation. |
| [`pdfjs-dist`](https://mozilla.github.io/pdf.js/) | Apache-2.0 | PDF preview. |
| [`picocolors`](https://github.com/alexeyraspopov/picocolors) | ISC | Terminal colors. |
| [`react-markdown`](https://github.com/remarkjs/react-markdown) / `remark-gfm` | MIT | Transcript markdown rendering. |
| [`react-devtools-core`](https://github.com/facebook/react) | MIT | Development tooling embedded by the Ink stack. |
| [`sonner`](https://github.com/emilkowalski/sonner) | MIT | Toast notifications. |
| [`tailwind-merge`](https://github.com/dcastil/tailwind-merge) | MIT | Class merging. |

Build-only tools are not redistributed in the application bundle. They include
TypeScript, Vite, PostCSS, Autoprefixer, Playwright's test runner, and
`ink-testing-library`; their licenses remain with their packages.

## Vendored role catalog

`resources/agent-catalog/agency-agents/` is MIT-licensed material from
[`msitarzewski/agency-agents`](https://github.com/msitarzewski/agency-agents),
`Copyright (c) 2025 AgentLand Contributors`. The complete upstream license and
provenance are preserved at:

- `resources/agent-catalog/agency-agents/LICENSE`
- `resources/agent-catalog/agency-agents/PROVENANCE.md`

## Bundled license texts

The packaged application preserves the `LICENSE`/`license`/`COPYING` and
`ThirdPartyNotices.txt` files that ship with bundled npm packages (including
Playwright and Playwright Core). The AgentLand catalog license travels with the
catalog. Chromium for Testing carries its own license and credits files. If you
redistribute a modified bundle, keep those files with it.

## Upstream origin

ForgeOrbit is based on the MIT-licensed Agetor project, originally created by
Alamo Saravali. See [NOTICE.md](./NOTICE.md) and [LICENSE](./LICENSE).
