# Architecture decisions (ADR)

Each file is one settled decision: context, decision, consequences.
This is the contributor version of the "Settled decisions" table in CLAUDE.md. **Do not propose again** a decision
here unless new measurements change the context; in that case open an issue with the measurements, don't send a PR directly.

| # | Decision | Status |
|---|---|---|
| [0001](0001-electron-typescript.md) | Electron + TypeScript | Settled |
| [0002](0002-capture-desktopcapturer.md) | Capture with `desktopCapturer` loopback, behind a JSON-lines protocol | Settled |
| [0003](0003-asr-whisper-local.md) | Default ASR: whisper.cpp large-v3 + Metal on the device | Settled (no CoreML) |
| [0004](0004-language-vi-hard.md) | Forced meeting language for whisper, `vi` by default | Settled |
| [0005](0005-near-live.md) | Near-live (40–60 s behind), not true live | Settled; Soniox real-time exception |
| [0006](0006-ram-sequential.md) | Whisper and the local LLM run sequentially, never in RAM together | Settled |
| [0007](0007-language-layers.md) | Four language layers, layer 3 (deterministic) before layer 4 (LLM) | Settled |
| [0008](0008-llm-swappable.md) | LLM behind an interface: API (Anthropic, OpenAI) or local (llama.cpp) | Settled |
| [0009](0009-speakers.md) | Two tracks Me/Them + speaker separation by voice (CAM++) | Settled |
| [0010](0010-output-markdown.md) | One markdown file per meeting (+ versioned note.json) | Settled |
| [0011](0011-meeting-detection.md) | Meeting detection by the app holding the mic; ask only, never record on its own | Settled |
| [0012](0012-license-policy.md) | MIT + CLA; no GPL/LGPL/AGPL, no Commons Clause | Settled |
| [0013](0013-benchmark-in-lab.md) | Benchmark tooling lives in a separate repo, not here | Settled |
| [0014](0014-pro-server-side.md) | Pro features: open client here, private server decides who may use them | Settled; only the account is built |
