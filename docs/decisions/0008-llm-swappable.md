# 0008. LLM behind a swappable interface

**Context.** Layer 4 and the summary need an LLM. Some users can use an API, some may not send transcripts out.

**Decision.** The `LLMProvider` interface (`src/core/llm.ts`). Providers: Anthropic (default `claude-sonnet-5-5`), OpenAI
(Chat Completions via fetch), or local (llama.cpp's `llama-server`, GGUF model). The provider itself tells the pipeline how to use it
(`stages`: whether layer 4 runs, whether the summary has an outline pass); the pipeline never compares provider names.

**Consequences.**
- The CLI has `llm.provider: auto` (first API with a key, otherwise local). The app has **no** "Auto": choose explicitly, first run writes `local`.
- Missing key for the chosen provider → only the summary is lost, not the transcript.
- Keys are stored with the Keychain in the app and reach the CLI only through the child process's environment variables.
- Each API's model is selectable in the app.
- Local model: Qwen3.5-9B, 32k context (a ~50-minute meeting fits in one pass).
- Default API: Sonnet 5.5 ("Action items" on par with Opus, cheaper). Measurements: [design/llm.md](../design/llm.md).
