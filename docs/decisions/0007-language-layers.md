# 0007. Four language layers, layer 3 before layer 4

**Context.** Whisper hears "cam pên" (campaign), "lan đing pết" (landing page). No single layer is enough on its own.

**Decision.**
1. **Prompt biasing:** a natural Vietnamese sentence containing the meeting's terms as `initial_prompt` (~224 tokens), not a bare list.
2. **Whisper** large-v3, `language=vi`, chunks of 25–30 s.
3. **Transcription fix table:** strip diacritics + lowercase, word-level fuzzy match (thresholded Levenshtein), only the meeting's terms. Deterministic, tested.
4. **LLM refine:** fix only misheard terms; no paraphrasing/condensing/deleting; keep length and timestamps; run over overlapping windows.

Layer 3 before layer 4: layer 3 is free and certain, so it cleans up first; the LLM does better on text that is already partly clean.

**Consequences.**
- No hardcoded phonetic variants in code: only in `data/`.
- Layer 3: words ≤ 6 characters match exactly only; a term's own name doesn't match words with Vietnamese diacritics ("rồi" ≠ "ROI").
- Layer 1 A/B measurements: having a prompt, even off-topic, gives ×4 punctuation; on-topic terms are clearly more accurate; but the prompt
  also pulls similar-sounding words toward the terms. Details: [design/language-layers.md](../design/language-layers.md).
- Layer 4 is off by default for the local LLM (measured with Qwen3-8B: more wrong fixes than right ones; Qwen3.5-9B not measured yet).
