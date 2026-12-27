# 0010. One markdown file per meeting

**Context.** Users want files that are readable, portable, not locked in the app.

**Decision.** One `.md` per meeting in one folder (summary, handwritten notes, timestamped transcript). The app reads the structured
`.note.json` next to it and never parses markdown.

**Consequences.**
- `.note.json` keeps every version: "Summarize again" with a different model keeps the old version (both summary and transcript); the same model replaces it,
  unless the user edited that version.
  "Action items" ticks are kept when the item's content doesn't change.
- The summary is edited **one line at a time**: change the words, delete, add, move, turn a point into an action item or back. Reason: the AI's list of
  action items can miss some or have too many, and no prompt fixes one without the other ([llm.md](../design/llm.md)); the user must be able to correct it.
- "My notes" is one field where each Enter is a line that can be dragged or deleted, saved automatically.
- **Bold and italic** in both, because markdown has them and any other program shows them. No underline: markdown has none.
- **Bullets** with Tab and Shift+Tab: in "My notes" a line becomes a bullet and goes deeper; in the summary, where every line is one, it goes under the line above.
- No note editor beyond that: no headings, numbered lists, colours or other formatting, no "/" menu, no editing of the summary's headings or timestamps. The transcript is not edited.
