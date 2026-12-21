# 0005. Near-live, not true live

**Context.** Users want to see text during the meeting. True live (2–3 s behind) needs short chunks: whisper gets little context,
code-switching gets worse — exactly the metric we need to win. LocalAgreement-2-style algorithms cost ~13× compute.

**Decision.** The transcript during the meeting is 40–60 s behind, with 25–30 s VAD chunks just like post-meeting processing. No partial text, no
self-rewriting text.

**Consequences.**
- Chunks during the meeting are identical to post-meeting chunks (tested), so the post-meeting pipeline keeps the near-live part and only recognizes what is missing.
- Latency safety valve: more than 3 minutes behind and still growing → pause, unload whisper, retry after 10 minutes.

**Exception.** Soniox only (`asr.engine: soniox`): real-time over WebSocket, with partial text. Whisper is always near-live.
