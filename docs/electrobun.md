# Offline macOS arm64 SDK

ForgeOrbit selects Electrobun 2.0.8 (commit `3a618ef823e6d7755326b8783ca5b9e14b94a209`), Hutch 0.31.0 and Bun 1.4.4 with system WebKit. The host Bun used for the frozen package install can differ. Validation used 1.4.3. A compiler used upstream does not select the packaged runtime.

Use a new, private, canonical directory outside the source selection. Obtain the first four files below from the [Electrobun release](https://github.com/blackboardsh/electrobun/releases/tag/v2.0.8) and the last from [Bun](https://github.com/oven-sh/bun/releases/tag/bun-v1.4.4). Compare both artifact indexes and release checksums. Verify the following SHA-256 values before extracting or executing anything.

```text
dbc5af5ccf195083c864f46b3f1974fba52a24ce3b615695e02c1fdd818dd660  electrobun-artifacts.json
ca5ce353c13ba9f2478d4c2d029d9276c352b4ce4685be028e70759e257c4839  electrobun-core-darwin-arm64.tar.gz
cbcd604b47290325f7e930d4244dffc3d52895424b8474cbd6902ed84fb6c067  electrobun-hutch-macos-arm64.tar.gz
403e05624ed6d74af51fcb5f495af53e107e13c896f1a96ac0eff6724481ace6  hutch-artifacts.json
c240d7f0ccb90c263a849fcdb09b7ee62630d921348ed6aafda86b9d577bc510  bun-darwin-aarch64.zip
```

Inspect member lists for unexpected paths, duplicates, links and special files. Extract just the regular members and directories of each verified archive with executable bits preserved. Set `FORGEORBIT_SDK_ROOT` to the canonical parent of these three directories.

- `core/` contains `native-devkit.json`, `api/`, the launcher, libraries and tools directly.
- `hutch/hutch-v0.31.0-macos-arm64/` contains `bin/` and the release receipt.
- `bun/bun-darwin-aarch64/bun` is the exact runtime.

Keep normal macOS admission checks enabled. Inspect architectures and signatures. The ad-hoc seals on SDK tools establish integrity only. Reject a changed or rejected binary and reacquire its original archive. Never re-sign a rejected input. The offline verifier checks all regular files against reviewed trees and verifies the arm64 signatures before dispatch. The npm wrapper comes from the frozen lock. No CLI from a global install or a v1 SDK is needed.

```sh
bun --no-env-file install --frozen-lockfile --ignore-scripts
bun run sdk:prepare
bun run typecheck
bun test --isolate ./src/bun/native-sdk-build.test.ts ./src/bun/native-sdk-rpc.test.ts
```

Hutch projects the checked private SDK copy into ignored `.hutch/devkit`. ForgeOrbit selects native IPC, verifies the embedded launcher and installs its supervisor, and selects non-persistent WebKit storage for ephemeral QA. A changed projection stops preparation. Preserve the failed output separately and start from a fresh source export with the reviewed inputs. The QA runtime belongs to its original output path and must remain there.

## Native inputs

Use a private project directory with independently verified arm64 dependencies. The packaging scripts copy `node_modules` and `vendor` into a fresh directory with its own home and temporary files. Stage the following inputs before packaging.

- The frozen install skips Sharp's native install script. Restore the verified `build/Release` and `vendor/8.14.5` trees for Sharp 0.32.6 under `node_modules/sharp/`. Check for `build/Release/sharp-darwin-arm64v8.node` and `vendor/8.14.5/darwin-arm64v8/lib/libvips-cpp.42.dylib` before importing Transformers. Also check the ONNX binding at `node_modules/onnxruntime-node/bin/napi-v3/darwin/arm64/onnxruntime_binding.node`.
- Stage the complete model under `node_modules/@xenova/transformers/.cache/Xenova/paraphrase-multilingual-MiniLM-L12-v2/`, including `tokenizer.json` and `onnx/model_quantized.onnx`.
- For offline tmux, restore the complete seven-file `vendor/tmux/arm64/` directory from the reviewed input set. Check the binary, four libraries, modes and the two original stamp files (`.deploy-target` and `.signed-by`) against [the offline verifier](../scripts/fetch-tmux.ts). A locally compiled binary can differ. Do not manufacture stamps or change the pins to admit it.
- Prepare the Chromium revision required by the locked Playwright version in `vendor/chromium`. Run `bun run vendor:browser` against a verified Playwright cache before entering the isolated build. See the [preparation commands](../README.md#build-a-local-app-bundle) if downloads are permitted.

The lockfile alone cannot supply these cached inputs. Use a previously verified archive with a matching inventory. Sharp's locked package records the libvips archive integrity under `config.integrity.darwin-arm64v8`. Use these SHA-256 values to cross-check the extracted native files against the reviewed offline set before executing them.

```text
13025c75d45b6a083da1ed35e0986d71bb1a907bccef8ec800fce3bad98831b5  sharp-darwin-arm64v8.node
217e8944ed7b42f59db5345485a80841bdb0a3b0507fd67225f887f2026768a2  libvips-cpp.42.dylib
e7535d30628c19bd3da25184cc64a22f0f4f7ed92b83c251298dd06948612770  libonnxruntime.1.14.0.dylib
45009cb7c6dc53022a194eec89151551f8ee5168f1788587ea8e90a21e368ca1  onnxruntime_binding.node
```

Stop offline preparation if the trusted set is unavailable. Reacquire and review missing inputs separately. Keep lifecycle scripts disabled during the frozen install.

## Native development

After SDK preparation, run these commands in the checkout before starting the watcher. Hutch copies `dist/index.html`, `dist/assets` and the vendor helpers even when Vite serves the live view. The browser hook also requires staged Chromium. The normal tmux step can download pinned sources if it needs to build a portable binary.

```sh
bun run vendor:tmux
bun run vendor:notifier
bun run vendor:disclaim
bun run vendor:owner-trust
bun run vendor:native-computer
bun run vendor:browser
bun --no-env-file node_modules/vite/bin/vite.js build
```

Use `bun run dev` for native watch or `bun run dev:hmr` to start Vite alongside it. Both launch with the production bundle identifier `app.forgeorbit` despite the separate development data directory. A private home alone does not isolate the WebKit store.

## Ephemeral QA and local packaging

Use the following commands only with the reviewed ad-hoc arm64 tmux set in `vendor/tmux/arm64`. Keep the offline flag scoped to each command. Preview, live QA and standalone `vendor:tmux` reject it. For isolated QA, leave `FORGEORBIT_QA_LIVE_IDENTITY` unset and use a fresh private output directory.

```sh
qa_root="$(mktemp -d /private/tmp/fo-native-ux-XXXXXXXX)" &&
  FORGEORBIT_QA_OUTPUT_ROOT="$qa_root" FORGEORBIT_OFFLINE_TMUX=1 bun run build:qa-native
```

The QA build does not enroll trust. Never launch an ordinary package for an isolated QA check. The following separate command writes a production-identity ad-hoc build. Keep it separate from installed applications.

```sh
FORGEORBIT_OFFLINE_TMUX=1 bun run build:local
```

Local, preview and QA updates stay disabled. The stable opt-in is blocked because the v2 Core update transaction does not expose or bind the extra ForgeOrbit manifest fields. Stable release and update verification require separate qualification. See [release versioning](release-versioning.md).
