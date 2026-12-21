# 0006. Whisper and the local LLM run sequentially

**Context.** The target machine has 16 GB. whisper large-v3 is ~3.9 GB; a local LLM is a few GB plus KV cache. Both at once means swapping,
and the LLM drops from ~20 to ~1 token/s.

**Decision.** Never design on the assumption that both are in RAM together. During the meeting: whisper only. After the meeting: unload
whisper, then load the LLM.

**Consequences.**
- In the code structure: the pipeline has two "phases"; each model lives only inside its phase function and is stopped in `finally`; the LLM phase
  starts after the ASR phase returns (`src/pipeline/runner.ts`, `src/pipeline/`).
- Explicit check (`adapters/models/ram.ts`): machine-wide model lock (O_EXCL file) + comparing need against free RAM as macOS measures it.
  If short, refuse with concrete numbers; never shrink the model on its own, never unload another model.
- The processing queue doesn't run while recording with near-live (whisper belongs to the worker).
- Speed valve for the local LLM: slower than the threshold → stop early and report that the machine is overloaded.
