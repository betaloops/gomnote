# 0004. Forced meeting language for whisper, `vi` by default

**Context.** Speech mixes two languages. Whisper's auto-detect picks one language for the whole chunk; a wrong guess yields a translation or
endless repetition. Some meetings are held entirely in English: forcing `vi` on them has the same effect.

**Decision.** Whisper always runs with a forced language: `vi` (default: Vietnamese with English terms mixed in) or `en` (the whole meeting is in
English). The user chooses it in Settings → AI models; the meeting keeps it. No auto-detect, no language lock. Plus `no_language_probabilities`
so the server doesn't run an extra encoder pass to detect the language.

**Consequences.**
- In a `vi` meeting, English words come out right thanks to layer 1 (prompt), layer 3 and layer 4 ([0007](0007-language-layers.md)), not by switching language.
- `asr.language` in config is the language of **new** meetings. Each meeting stores its own (`session.json.language`; missing = `vi`), so making
  the notes again later uses the language it was recorded in, whatever the setting says by then.
- In an `en` meeting the layers made for Vietnamese speech are off (`domain/lang/meeting-language.ts`).
- The summary's language is not part of this decision: it is read off the finished transcript, or chosen
  ([language-layers.md](../design/language-layers.md#summary-language)).
- Endless repetition from whisper is almost always a sign of the wrong language: `domain/asr/hallucination.ts` catches it and reruns that chunk once.
- This rule belongs to the whisper decoder. Soniox takes hints: `["vi","en"]` for a `vi` meeting, `["en"]` for an `en` one.
