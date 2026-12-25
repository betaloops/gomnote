# Summary templates

Templates by meeting type (daily stand-up, weekly meeting, 1:1, review, brainstorm, client meeting, interview): the content groups and rules
of each type. The shared prompt, the schema and "Action items" do not change with the template.

Design notes: how this part works, why, and the measurements so far.
"Not measured yet" / "not tried yet" mark open work. Shared summary prompt: [llm.md](llm.md).

## Decision

1. Built-in templates: General, Daily stand-up, Weekly team meeting, 1:1, Review / feedback, Brainstorm, Client meeting,
   **Job interview**, **User interview**.
2. **Custom templates exist**, with headings, a description per group **and rules**. This is a deliberate exception to "No prompt editing
   box in the app" ([llm.md](llm.md), "Prompts in one place"): the user writes only the template's part; the shared prompt, schema and todo rules stay as they are.
3. **Automatic template suggestion exists** (suggestion only, the user confirms).
4. **Note versions: one version per (model, template)**. "Summarize again" with another template keeps the old version.

## Meeting types considered

Taken from the templates of Granola, Fireflies, tl;dv, Otter, Notion AI, then filtered by our users (Vietnamese teams, internal and client meetings).
Built in: the 9 templates above. Not built in (users can create them): kickoff / planning (goals & KPIs, scope, budget, timeline,
roles, risks), retro (went well, went badly, improve), sales / discovery (needs, budget, decision maker, timeline, objections,
next steps), training / all-hands (key points, Q&A).

Three templates match meetings that the General template handled poorly ([llm.md](llm.md)): **Weekly team meeting** (an 82-minute operations meeting,
produced 54 action items because reports were treated as action items), **Review / feedback** (a video feedback meeting, 27 action items because every fix detail became an action item), **Daily stand-up**
(plans people described for themselves were treated as action items).

## What a template is

`SummaryTemplate` (`core/data.ts`): `id`, `name`, `hint` (when to use it), `sections` (the groups), `rules` (its own rules), `other`
(whether it has a "Khác" (Other) group). A group `{ heading, guide, each? }`: `heading` is fixed, or with `each` it is a **repeating group**, one group per person /
team / item / question, and the heading is that thing's name. No groups = free groups as in the General template. Built-in templates are in
`domain/prompts/templates.ts`. `name`/`hint` are English i18n keys; the labels in the app are in `app/templates.ts` `BUILT_IN_LABELS`
(written as `t("…")` directly in code so the i18n test picks up the keys; the test ties them to the domain's `name`/`hint`). Headings, guides and
rules sent to the LLM should be written in Vietnamese like every prompt, and must not use a specific person / company / topic as an example
(measured with Qwen3-8B: the model copied the example verbatim into the notes).

**A template only replaces the sections part**, it does not change the `SummaryOutput` schema: `renderNote`, `todos.ts` (ticks, filter by person), version
comparison, `missingTopics` and the lab all stay unchanged. "Action items" always comes first, the todo rules (F1 97% with Sonnet) stay as they are; a template only
**adds** rules.

## Prompt

`summarySystem(notes, custom, template)` (`prompts/summary.ts`): `SUMMARY_TAIL` = `TODOS_RULES` + `SECTIONS_FREE`
(+ `SECTIONS_SHORT`, the shared "NGẮN GỌN" (keep it short) part).
- General template, or no template: the prompt is **byte-identical** to the measured version (test `summary-templates.test.ts` holds this).
- Template with groups: `TODOS_RULES` + the list of groups in order (`- heading "X": <guide>` or `- Một nhóm cho mỗi <đơn vị>, heading
  gọi tên <đơn vị> đó như trong transcript: <guide>` ("one group per <unit>, the heading names that <unit> as in the transcript")), the "Khác" group if `other`,
  "nhóm không bàn tới thì bỏ" (drop groups not discussed), "KHÔNG BỎ SÓT CHỦ ĐỀ" (don't miss any topic), `SECTIONS_SHORT`, then the block
  "Luật riêng của loại cuộc họp này (khi khác luật chung ở trên thì theo luật này)" (this meeting type's own rules; they win over the general rules above).
- Template without groups but with rules (a custom template): free groups + rules.
- `llm.summarySystem` (the lab's hand-written prompt) wins over the template: no groups applied, no reordering.
- Only the write-up pass (and the merge pass when split into parts) reads the template. Outline, per-part notes and missed topics stay unchanged.
- `test/domain/prompts.test.ts` runs the field check on the prompt of **every** built-in template.

## Code rule: `fitTemplate` (`domain/summarize/note.ts`)

Runs after `applyRules`, after adding missed topics and restored action items/decisions, right before `renderNote`:
- Fixed groups in template order. Headings match by words (case-insensitive, ignoring punctuation): equal, or one is a whole-word
  prefix of the other ("Vướng mắc" = "Vướng mắc cần xử lý"). If the model writes a group twice, merge.
- Other groups: go into the repeating group if the template has one (keeping the model's order, placed at the repeating group's slot), otherwise into "Khác".
  "Khác" and "Điều đã chốt khác" (other decisions, `RESTORED_DECISIONS`) always go into "Khác" at the end. **No point is dropped** for not fitting the template, even when
  the template has no "Khác" group.
- Empty groups are dropped. Missed topics (`writeTopic`) go into "Khác" when the template has groups (the topic name is not one of the template's groups).

## Choosing a template and the run flow

- `session.json.template`: the template the user picked for the meeting (absent = follow the folder). In `folders.json` each folder has
  `template` (absent = General). Choice: the meeting's template → the folder's → General; an id that no longer exists (a deleted custom template) is skipped
  (`resolveTemplate`).
- The CLI does not read `folders.json` (its path depends on the app's isolated mode), so **the app picks the template and passes
  `run --template <id>`** (`templateForRun`, `cli-runner.ts`). When the CLI runs `run --session` on its own, it uses the meeting's template; `--template`
  wins. `summarize --template`, `prompt --template --json` (prints the template's `summarySystem`) for the lab. Unknown id → error (a typo must not
  silently summarize with General).
- App: the meeting's meta line has "Template: X ▾" **only while there is no summary** (recording, notes not created, error, processing).
  The menu lists the templates with descriptions, plus "Use the folder's template" when the meeting has its own template and the folder also has one. The folder page has
  "Default template: X ▾". While recording, changing the template goes through `RecordingSession.setTemplate` (because the recorder holds session.json).
- **Once there is a summary**: the meta line only shows
  "Template: X" (plain text, not clickable), where X is the template of the **version being viewed**. The template suggestion bar does not show. To use another template,
  the only way is "Summarize again…" / "Recreate notes…" in the ⋯ menu; both commands ask for the template.
- "Summarize again…" / "Recreate notes…" in the ⋯ menu open the template list (the current template has ✓) →
  IPC `resummarize(id, template)` / `process(id, template)` → a confirmation dialog with a "Template: X" line, and "will replace the old version" only when a version
  with the same (model, template) exists (`reprocessPlan(id, template)`). The template chosen here becomes the meeting's template **only after confirming**;
  cancelling changes nothing.
- Versions: `SummaryVersion.template` + `templateName` (the name at run time, for custom templates renamed/deleted later); absent = General.
  `addSummaryVersion` replaces the version with the same (model, template), unless the user edited it ([notes.md](notes.md#editing-the-summary)). The "Version" chip reads "<model> · <template>" when the template is not General.

## Not measured yet

- **Not run with a real LLM yet** (a test run with Qwen3.5-9B was blocked by the RAM gate because the machine was busy; no API calls without asking).
  To measure in gomnote-lab: the 82-minute operations meeting with the Weekly team meeting template (number of action items, action items without an owner), the video feedback meeting with the
  Review / feedback template, "Action items" F1 on the answer-key set with the General template (must not change, since the prompt is byte-identical to the measured one)
  and with other templates (whether their own rules lower recall). Local Qwen: the JSON grammar is unchanged, but the prompt is ~1–2k characters longer.
- Whether the model writes the fixed headings correctly, or `fitTemplate` has to regroup a lot.

## Custom templates

Users can write the headings, descriptions and rules.

- File `templates.json` next to `folders.json` in app support (isolated mode: userData, like `folders.json`).
  Shape `{version: 1, templates: SummaryTemplate[]}`. Schema: `core/schema/templates.ts`; repo: `adapters/storage/templates.ts`.
  - A broken template drops only that template: the id does not match `^t[0-9a-z]{6,24}$`, so it cannot overwrite a built-in id; or the name is empty.
  - Missing file = no templates.
  - Unreadable file: the app shows 0 custom templates, Save/Delete report an error, **no overwrite**.
- `normalizeTemplate` (`domain/prompts/templates.ts`) checks and cleans what the user typed:
  - Collapses whitespace; removes `<`, `>` and control characters (the prompt wraps data in tags).
  - Removes double quotes from headings, because the prompt puts headings in double quotes itself.
  - Drops empty group rows. An empty description gets the default sentence.
  - Limits (`TEMPLATE_LIMITS`): name 60, description 200, at most 10 groups, heading 80, group description 400, rules 2000, at most 50 templates.
  - Rejects: missing name, a group with a description but no heading, more than 1 repeating group, 2 identical headings (case-insensitive).
  - No groups = free groups as in General, plus its own rules.
- App: `TemplateService` (`app/templates.ts`) holds `own` and `AppState.templates`.
  - Each edit: read the file, apply the change, write the file (atomic), then push to the window.
  - Deleting a template: folders using it go back to General. Meetings that chose it fall back to the folder's template (`resolveTemplate` skips ids
    that no longer exist). Existing versions keep `templateName`.
- Settings → **Summary templates** (`renderer/app/tpl-edit.ts`). The UI says "section" (vi "mục") for a group and "extra instructions" for the rules.
  - List: one card per template (custom ones first) with its name, when to use it and its sections (`TemplateItem.sections`), so what a
    template gives shows without opening it. Click a card = edit; the card's ⋯ menu has Edit, Duplicate, Restore / Delete (both ask first).
    "General" cannot be edited, so clicking it opens a copy. "New template" offers a blank one or a copy of any template.
  - Editor, two columns (stacked when narrow): the form, and a **preview** of the summary's layout that follows the typing: action items,
    the sections in order with what the AI was asked to write in each, a repeating section shown twice, "Other".
  - Form: name, when to use it, sections (title, what the AI writes there, "Repeat" switch, ↑ ↓ ×), "Other" switch, extra instructions (folded:
    optional, and the built-in ones read like prompt text). With "Repeat" on, the title becomes "For each [what]"; only one section may
    repeat, so the other sections do not show the switch. One-click section ideas (decisions, problems…) come filled in.
  - Save (also ⌘S) / Cancel are in the pane's header, always in sight. Back, ⌘[ and Cancel return to the list; with unsaved changes the header
    asks "Discard your changes?" first. Going to another settings pane keeps the text being edited.
  - A missing name or title and a repeated title show under the field, which gets the focus. Other `normalizeTemplate` / file errors show at
    the top of the form.
  - The text being typed lives in `S.tplEdit` (the form is re-read on each `input`). The render key changes only when the structure changes
    (`tplRev`), so typing re-renders only the preview.
  - The template menus (meeting, re-record, folder) have "Manage templates…" at the end.
- **Editing a built-in template**: editing a built-in template saves a template **with the same id** in
  `templates.json`. `resolveTemplate` checks the user's templates first, so the edited version replaces the original in every meeting and folder using it.
  - The card shows an "Edited" label; "Restore the original" (⋯ menu, or in the editor): deletes the edited version, back to the app's version; folders and meetings keep that template.
  - **"General" cannot be edited, only duplicated**: it is the measured default prompt (byte-identical to `SUMMARY_SYSTEM`).
  - The repo only keeps ids of real built-in templates (`usableTemplates`), one version per id. Edited versions do not count toward the 50-template limit.
  - The name is saved exactly as the user edited it; changing the UI language does not translate that name.
- The CLI does not know the app home. When the template is a custom one, the app passes `run --template <id> --templates <templates.json>`.
  `--templates` also exists on `summarize` and `prompt`. Without `--templates`, a custom template id is an "unknown id" → error.

## Template suggestion

Only a suggestion: never applied on its own. Stored in `session.json.templateSuggest {id, from: "recurring" | "context", dismissed?}`.
The window shows a bar "… [Use “X”] [×]" under the meta line, on both the recording screen and the detail screen. The bar shows only when all of these hold:
- the meeting has no template of its own;
- the suggestion differs from the template the meeting is using (e.g. the folder's template);
- the suggested id is still in the template list.

"Use" = picking the template as in the menu. × sets `dismissed`, and that meeting
is not suggested again.

- **Recurring schedule** (`domain/summarize/template-suggest.ts`, runs when recording starts, not when continuing with a later part):
  - Only considers earlier meetings that **picked** a template themselves (not the folder's template, not General). Takes the ones within 8 weeks,
    with a start time ≤ 45 minutes apart, that meet one of:
    - same weekday (weekly meeting);
    - or within 14 days there were ≥ 3 different days with a meeting at the same time (daily stand-up).
  - Picks the template used most among those meetings; on a tie, the most recent meeting. Local time.
  - No LLM, 0 ms.
- **From context**: shares the context-guess LLM passes (from minute 4, `app/live-context.ts`), no extra call.
  - Only asks when the meeting has no template and no suggestion yet, i.e. the recurring schedule takes priority.
  - When asking: adds `CONTEXT_TEMPLATE_RULE` to the system prompt, a `<templates>` block (id | name | when to use, General left out) and
    a `template` field (`ContextTemplateOutput`).
  - `checkTemplate` only accepts ids in the list, and only when `sure`.
  - Without the list, the prompt and schema have no template part. The lab's `live-context` does not pass the list.
  - The context-guess pass only runs when there is a whisper prompt and an API. So with Soniox or a local LLM there is only the recurring-schedule suggestion.
- "2 speakers → 1:1" is not done: while recording, the number of speakers is not known for sure (the `them` track is not separated by person yet).
- **Not measured yet**: accuracy of the context suggestion; not run with a real API, because transcripts are not sent without asking.
