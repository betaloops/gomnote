# Contributing to Gomnote

Thanks for your interest. This document covers how to set up the environment, run the checks, and the rules review will ask about.
Everyone takes part under the [code of conduct](CODE_OF_CONDUCT.md).

## Before you start

- Target hardware: 16 GB RAM; the models must fit in it ([docs/design/models-ram.md](../docs/design/models-ram.md)).
- Read [docs/architecture.md](../docs/architecture.md) (processes, data, where to change things when adding something) and
  [docs/decisions/](../docs/decisions/) (settled decisions). To change a settled decision: open an issue with measurements first, don't send a PR directly.
- Large changes (new feature, data file format change, new dependency): open an issue first to agree on it.
- Internal vocabulary (layer 1–4, near-live, track…): [docs/glossary.md](../docs/glossary.md).
- Before changing an area, read that area's design notes: [docs/design/](../docs/README.md#design-by-area).
- Docs and code comments are written in English. Issues and PRs in English or Vietnamese are both welcome.

## Setting up

```bash
npm run app                                 # first run: npm install + build whisper-server, llama-server, mic-watch into vendor/
npm run cli -- models pull small silero-vad # CLI only: a small model is enough to try things out (the app downloads its own)
```

`npm run app` runs `scripts/bootstrap.mjs` first: each step is skipped when done, and a binary is rebuilt when its pinned tag
(`whisper` / `llama` in `scripts/setup-native.mjs`) or mic-watch's source changes. If mic-watch (Swift) fails to build, the app still
opens without meeting detection, and the terminal prints the cause and the commands that fix it (usually a broken Xcode Command Line Tools install). Run the app with `npm run app` (on macOS through `scripts/run-app.sh`, **not** `electron .`: macOS grants the Microphone / System Audio
Recording permissions to the `vendor/Gomnote.app` bundle; run from a terminal, the system audio track is silent with no error).

On Windows (x64) the same `npm run app` works from source. Only Node.js ≥ 22 must be installed first (`winget install OpenJS.NodeJS.LTS Git.Git`
gets it and git); `npm run app` then finds git, CMake, Visual Studio Build Tools (C++) and the Vulkan SDK, and offers to install what is
missing with winget (`scripts/windows-tools.mjs`; without a terminal, only with `GOMNOTE_INSTALL_TOOLS=1`). With the Vulkan SDK,
whisper and llama are built for the GPU and the CPU, otherwise for the CPU only (`GOMNOTE_GGML_BACKEND=cpu|vulkan` forces one).
`npm run release -- --unsigned` makes the installer ([docs/design/release.md](../docs/design/release.md#windows-installer)); it also needs NSIS (`winget install NSIS.NSIS`).

You don't need a microphone or a real meeting to try things:

```bash
npm run cli -- run cuoc-hop.m4a --model small --no-llm             # pipeline, no API calls
npm run cli -- record --mock cuoc-hop.m4a                          # recorder from a file
GOMNOTE_AUDIO_MOCK=x.m4a GOMNOTE_RECORDINGS_DIR=/tmp/x GOMNOTE_SELFTEST=60 ./scripts/run-app.sh   # app records from a file
GOMNOTE_SCREENSHOT=/tmp/a.png GOMNOTE_SCREENSHOT_VIEW=settings ./scripts/run-app.sh                 # capture one screen
./scripts/first-run.sh                                                   # app as on a new machine (onboarding), doesn't touch real data
```

These test modes don't write to your real data.

## Checks before sending a PR

```bash
npm run typecheck   # both src and test
npm run lint        # Biome lint; any warning is a FAIL
npm run format      # Biome format (CI checks with npm run format:check)
npm test            # vitest, pure logic, no models needed
npm run licenses    # FAIL if any license is outside the whitelist
```

CI does not run on pull requests, so run all of the above yourself; a maintainer runs them again before merging. Configure your editor from `.editorconfig`; formatting is decided by Biome, don't fix it by hand. List formatting-only commits in `.git-blame-ignore-revs`
(create it with the first one; GitHub reads it, locally `git config blame.ignoreRevsFile .git-blame-ignore-revs`). For UI changes, attach screenshots (before/after) to the PR.

## Codebase rules

- **The product name** is declared only in `src/core/app.ts` (`APP.name`, `APP.id`, `APP.envPrefix`). Don't write the string "Gomnote" in code.
- **UI text** is written in English, through `t("…")` (main) / `tr("…")` (renderer) with a string literal as the key, and the
  Vietnamese version is added to `src/core/i18n/vi.json`. Tests report missing ones. LLM prompts and log lines are not translated.
- **CLI log lines keep their exact wording** (the private benchmark repo `gomnote-lab` reads them, see [ADR 0013](../docs/decisions/0013-benchmark-in-lab.md)). New progress for the app = add an event type in `src/core/pipeline-events.ts`.
- **The app plays no sound while recording**, and the mic is opened without voice processing (see CLAUDE.md, "Mandatory technical rules").
- **RAM:** don't design anything that assumes whisper and the local LLM are in RAM at the same time ([ADR 0006](../docs/decisions/0006-ram-sequential.md)).
- **Renderer:** markup is built with the `` html`…` `` tag (it escapes every value), put on the page with `setHtml`/`replaceHtml`, never by assigning
  `innerHTML` directly; `trusted(...)` only for markup the code itself creates. No inline `style=""` (CSP blocks it).
  Shared state lives in `S` (`renderer/app/state.ts`).
- **IPC:** add commands through the contract in `src/electron/ipc/`, don't call `ipcMain.handle` directly.
- **Data files:** read through zod (`src/core/schema/`). If a structure change can't be understood by old readers, bump `version` + add a migration with tests.
- **No hardcoded phonetic spellings** in code: only in `data/` (`data/lexicon/*.json`).
- **Engines/providers:** code outside `src/adapters/asr/` doesn't compare engine ids (ask `ASR_ENGINE_DEFS`: `describe`, `models`, `realtime`;
  exception: the engine picker in the renderer); the pipeline doesn't compare provider names (ask `stages`/`describe`). The app doesn't import
  a specific provider directly: it goes through `adapters/llm/index.ts`.

## Dependencies

Only licenses in the whitelist (`scripts/spdx.mjs`). No GPL/AGPL/LGPL, no "MIT + Commons Clause", BUSL, SSPL…
`npm run licenses` reads the actual license files; a new package or a version bump may need a hand-review result recorded in
`scripts/license-review.json`. Prefer built-in macOS tools or WASM over native modules (native modules must be rebuilt for Electron's ABI).

## Data and privacy

Don't commit audio, transcripts, `secrets.json`, `voices.json` or dataset folders. Sample files in issues/PRs must be audio
you have the right to share and that everyone in it has agreed to.

## Commits and PRs

- **Commit messages are in English** (subject and body). Quoted Vietnamese data (transcript, prompt examples) may stay as is.
  PR descriptions and issues may be in English or Vietnamese.
- One PR, one thing; the message says **why**, not only what.
- Add tests for new logic, in the folder of the layer that holds the module (`test/domain/`, `test/app/`…); bug fixes come with a reproducing test when possible.
- Before your first PR you need to sign the [CLA](CLA.md); a bot will guide you in the PR.

Reporting a security vulnerability: **don't** open a public issue, see [SECURITY.md](SECURITY.md).
