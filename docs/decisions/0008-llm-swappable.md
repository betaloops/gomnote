# 0008. LLM behind a swappable interface

**Context.** Layer 4 and the summary need an LLM. Some users can use an API, some may not send transcripts out.

**Decision.** The `LLMProvider` interface (`src/core/llm.ts`). Providers: Anthropic (default `claude-opus-5-6`), OpenAI
(Chat Completions via fetch), local (llama.cpp's `llama-server`, GGUF model), Claude Code: the user's own `claude -p`,
signed in with their own Claude plan, one process per call, or Gomnote AI: our server asks an outside AI service with our keys, for accounts with Pro. The provider itself tells the pipeline how to use it
(`stages`: whether layer 4 runs, whether the summary has an outline pass); the pipeline never compares provider names.

**Consequences.**
- The CLI has `llm.provider: auto` (first API with a key, otherwise local). The app has **no** "Auto": choose explicitly, first run writes `local`.
- Missing key for the chosen provider → only the summary is lost, not the transcript.
- Keys are stored with the Keychain in the app and reach the CLI only through the child process's environment variables.
- Each API's model is selectable in the app.
- Local model: Qwen3.5-9B, 32k context (a ~50-minute meeting fits in one pass).
- Claude Code: default `claude-opus-5-6`, the model Settings recommends (the first-run provider is still `local`); full model ids as on the API (the plan is not billed per token).
- Claude Code is used only when chosen (`auto` never picks it: it spends the user's plan, shared with their own use of Claude Code).
  Gomnote does not hold the sign-in and ships no part of Claude Code; each user runs their own install for their own meetings.
  It runs isolated (no tools, none of the user's settings/hooks/MCP servers, no session history, empty cwd, no API key in its
  environment), because the transcript is untrusted text. Not installed → no summary from the CLI,
  the local model stands in in the app; the transcript survives either way.
  Meeting content then falls under the user's Claude plan terms (whether it may be used for training is their account setting), not the API's.
- Gomnote AI is used only when chosen (`auto` never picks it) and only from the app, which holds the account. Our server can read what it passes on and keeps none of it.
  No Pro → no summary, the transcript survives. Details: [design/cloud-llm.md](../design/cloud-llm.md).
- Default Anthropic API model: Opus 5.6, the same model as through Claude Code, at twice the list price of Sonnet 5.5, which stays in the list
  ("Action items" on par in the scores on record, which predate Opus 5.6 here). Measurements: [design/llm.md](../design/llm.md).
