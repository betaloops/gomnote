# Third-Party Notices

Gomnote is MIT-licensed. It uses the third-party software and models below.
The full license text of every bundled npm package is generated at build time
into `LICENSES.txt` (`npm run licenses`), which fails if any dependency is
outside the allowed list (MIT, ISC, BSD-2/3-Clause, Apache-2.0, 0BSD,
BlueOak-1.0.0, CC0-1.0, CC-BY-4.0, Unlicense, Python-2.0).

**Policy:** no GPL, AGPL or LGPL dependencies. ffmpeg is not used.

## Native components (built from source, not npm)

| Component | Version | License | Use |
|---|---|---|---|
| [whisper.cpp](https://github.com/ggml-org/whisper.cpp) (incl. ggml) | v1.9.6 | MIT — Copyright (c) 2023-2026 The ggml authors | Speech recognition (`whisper-server`, Metal) |
| [llama.cpp](https://github.com/ggml-org/llama.cpp) (incl. ggml) | b12699 | MIT — Copyright (c) 2023-2026 The ggml authors | Local LLM (`llama-server`, Metal), optional |

## Runtime-downloaded models (never shipped in the installer)

| Model | Source | License |
|---|---|---|
| Qwen3.5-9B (Q4_K_M GGUF), optional, default local LLM | © Alibaba Qwen team (`Qwen/Qwen3.5-9B`); GGUF quantization by Unsloth AI on Hugging Face (`unsloth/Qwen3.5-9B-GGUF`, pinned commit) | Apache-2.0 |
| Qwen3-8B (Q4_K_M GGUF), optional, alternative local LLM | © Alibaba Qwen team, published on Hugging Face (`Qwen/Qwen3-8B-GGUF`, pinned commit) | Apache-2.0 |
| Whisper large-v3 / large-v3-turbo / small (ggml) | weights © OpenAI; ggml conversion published by the whisper.cpp project on Hugging Face (`ggerganov/whisper.cpp`) | MIT |
| Silero VAD v6.3 (ONNX) | [snakers4/silero-vad](https://github.com/snakers4/silero-vad) | MIT — Copyright (c) 2020-present Silero Team |
| CAM++ speaker embedding, zh-en common advanced (ONNX) | © Alibaba Tongyi Lab (3D-Speaker), [ModelScope `iic/speech_campplus_sv_zh_en_16k-common_advanced`](https://www.modelscope.cn/models/iic/speech_campplus_sv_zh_en_16k-common_advanced); ONNX export published by [k2-fsa/sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) (Apache-2.0) | Apache-2.0 |
| DTLN-aec, 128 units (ONNX, two files) | by Nils L. Westhausen ([breizhn/DTLN-aec](https://github.com/breizhn/DTLN-aec)); ONNX conversion from the Anarlog project | MIT |

Models are verified by SHA-256 and checked against a license whitelist
(MIT / Apache-2.0 / BSD / CC-BY) in `src/adapters/models/registry.ts`.

## Key npm dependencies

| Package | License | Notes |
|---|---|---|
| `@anthropic-ai/sdk` | MIT | LLM API client |
| `onnxruntime-node` | MIT — Copyright (c) Microsoft Corporation | Runs Silero VAD and the speaker-embedding model. Bundles the native ONNX Runtime library; see below |
| `opusscript` | MIT | Opus encoding (recorder) and decoding; bundles **libopus** (BSD-3-Clause, © Xiph.Org Foundation and contributors) compiled to WebAssembly |
| `commander` | MIT | CLI |
| `zod` | MIT | Schema validation |

### ONNX Runtime native library

`onnxruntime-node` ships the native ONNX Runtime library (`libonnxruntime.*.dylib`), which
contains third-party code (protobuf, Eigen, abseil, flatbuffers, re2, Mbed TLS, …). The npm
package carries no license files, so ONNX Runtime's own `LICENSE` and `ThirdPartyNotices.txt`
for the installed version are kept in
[`third_party/onnxruntime-1.31.1/`](third_party/onnxruntime-1.31.1/) and must ship with the app.
Mbed TLS is dual-licensed Apache-2.0 OR GPL-2.0+ and is used under Apache-2.0; Eigen is MPL-2.0.
`npm run licenses` fails if the folder for the installed version is missing.

## App runtime

| Component | License | Notes |
|---|---|---|
| [Electron](https://github.com/electron/electron) 45 | MIT — Copyright (c) Electron contributors, 2013-2020 GitHub Inc. | Tray app shell. A devDependency; its runtime is the base of the installed app. |

Electron bundles Chromium, whose own notices ship as `LICENSES.chromium.html`
inside the Electron distribution. Among them, Chromium's media library
(`libffmpeg.dylib`) is LGPL-2.1, dynamically linked. In the installed app
(`scripts/release.sh`) the dylib stays a separate, replaceable file and
`LICENSES.chromium.html` ships in `Contents/Resources/licenses/`, with the other texts named here.

## Windows installer

| Component | License | Notes |
|---|---|---|
| [NSIS](https://nsis.sourceforge.io) 3 | zlib/libpng; its LZMA module CPL-1.0, with an exception for programs linked with it unmodified | Makes the setup .exe and the uninstaller, whose own code comes from it |
| Microsoft Visual C++ runtime (`msvcp140.dll`, `vcruntime140.dll`…) | Microsoft, redistributable under the Visual Studio license terms | Needed by ONNX Runtime, whisper-server and llama-server. Shipped unmodified, beside them |

On Windows, Chromium's media library is `ffmpeg.dll`, also a separate, replaceable file.

## System tools (not distributed)

- `afconvert` (part of macOS) — audio decoding, resampling and AAC encoding.
- Media Foundation (part of Windows) — audio decoding and AAC encoding.
