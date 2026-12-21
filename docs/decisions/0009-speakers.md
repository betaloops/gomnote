# 0009. Two tracks Me/Them + speaker separation by voice

**Context.** Two tracks only tell "Me" (mic) and "Them" (speakers). The notes need to know who spoke, especially for "Action items".

**Decision.** Track `me` is always "Me". Tracks `them`/`mixed`: CAM++ speaker embedding (ONNX, Apache-2.0) + clustering, named
by the user's saved voices; an unnamed voice is "Người mới N" ("New person N"). Only a name set by the user goes into the voice library (automatic matches
are not written back). Names from the call app (Accessibility tree) are only provisional names/suggestions, never added to the voice library on their own; on conflict the voice wins.

**Consequences.**
- `voices.json` is biometric data: 0600, no audio, not in the dataset, deletable in the app.
- No guessing names when the voice is unnamed and the call app gives no name.
- While recording, provisional names come from saved voices.
