# 0009. Two tracks Me/Them + speaker separation by voice

**Context.** Two tracks only tell "Me" (mic) and "Them" (speakers). The notes need to know who spoke, especially for "Action items".

**Decision.** Track `me` is "Me", unless several people talk into that mic: a meeting in one room, where nobody speaks on the computer's side, or
when the user says so for a meeting. Then it is split by voice like the others. One voice alone on the mic is always "Me". Tracks `them`/`mixed`: CAM++ speaker embedding (ONNX, Apache-2.0) + clustering, named
by the user's saved voices; an unnamed voice is "Người mới N" ("New person N"). Only a name set by the user goes into the voice library (automatic matches
are not written back). Names from the call app (Accessibility tree) are only provisional names/suggestions, never added to the voice library on their own; on conflict the voice wins.

**Consequences.**
- `voices.json` is biometric data: 0600, no audio, not in the dataset, deletable in the app.
- No guessing names when the voice is unnamed and the call app gives no name.
- In a call the mic is never split on a guess: without headphones it also holds the other side, whose voices would turn up twice.
- On a shared mic the user is recognized like anyone else, by a voice saved under their name. Until then they are "Người mới N" too.
- While recording, provisional names come from saved voices.
