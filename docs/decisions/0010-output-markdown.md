# 0010. One markdown file per meeting

**Context.** Users want files that are readable, portable, not locked in the app.

**Decision.** One `.md` per meeting in one folder (summary, handwritten notes, timestamped transcript). The app reads the structured
`.note.json` next to it and never parses markdown.

**Consequences.**
- `.note.json` keeps every version: "Summarize again" with a different model keeps the old version (both summary and transcript); the same model replaces it.
  "Action items" ticks are kept when the item's content doesn't change.
- No note editor, no editing summary/transcript in the app. Exception: the plain-text "My notes" box, saved automatically.
