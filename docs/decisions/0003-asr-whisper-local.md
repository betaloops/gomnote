# 0003. Default ASR: whisper.cpp large-v3 + Metal on the device

**Context.** The metric to win is Vietnamese with English terms mixed in. Meeting audio is sensitive data.

**Decision.** whisper.cpp's `whisper-server` (MIT) runs as a child process on 127.0.0.1 (random port), model
`large-v3`, Metal, at most 4 threads, `beam_size=5`. VAD: Silero. Every engine sits behind the `AsrEngine` interface speaking HTTP, so changing
engine is only a config change.

**Consequences.**
- Chunks of 25–30 s, cut at VAD boundaries; if too long, force-cut with overlap. Cutting at fixed times splits words.
- By default audio never leaves the machine. Cloud engines (Soniox, Gomnote AI for Pro, "Custom": a service by its base URL) are the user's choice.
- > 4 threads make ggml 5–200× slower: `config.ts` refuses.
- **No Core ML:** each load takes tens of minutes (compiling the encoder for the Neural Engine), with Metal seconds. Revisit only when whisper.cpp/macOS no longer take that long to compile **and** measurements show
  it is ≥ 1.5× faster with no worse transcript.
