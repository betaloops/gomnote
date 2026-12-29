# Prompts sent to the LLM

Every word Gomnote sends to an LLM lives in this folder: system prompts, appended rules, and the lead-in text around the data in the user message.
Code elsewhere only picks which call runs and fills in the data (transcript, the user's own notes).

| File                                                               | Call                                    | Output read by                                                                       |
| ------------------------------------------------------------------ | --------------------------------------- | ------------------------------------------------------------------------------------ |
| `summary.ts` `SUMMARY_SYSTEM` (+ `NOTES_RULE` via `summarySystem`) | Write the meeting notes                 | Schema `SummaryOutput` (`summarize/note.ts`)                                         |
| `summary.ts` `TOPIC_SYSTEM`                                        | Write up a missed topic on its own      | Schema `TopicOutput`                                                                 |
| `summary.ts` `OUTLINE_SYSTEM`                                      | Outline (local model)                   | `parseTopics`: lines `[a–b] name — keywords`                                         |
| `summary.ts` `PART_SYSTEM`                                         | Notes per part (long meetings)          | `markedLines`: lines `VIỆC:` (task) / `CHỐT:` (decision)                             |
| `summary.ts` `*Message`, `partNotes`                               | Lead-in text in the user message        |                                                                                      |
| `line.ts` `checkSystem`, `SHORTEN_SYSTEM`                          | One line of the summary: check, shorten | Schemas `CheckTodoOutput`, `CheckPointOutput`, `ShortenOutput` (`summarize/line.ts`) |
| `refine.ts`                                                        | Layer 4 refine                          | Schema `RefineOutput` (`lang/refine.ts`) + `acceptEdit`                              |
| `terms.ts`                                                         | Term suggestions                        | Schema `TermsOutput` (`lang/term-hints.ts`) + `checkTerms`                           |

Notes in English: `language.ts` swaps the phrases of these prompts that would end up in the notes (`IN_ENGLISH`), `context.ts` names the language.

The prompts themselves are in Vietnamese; every measurement in `docs/design/llm.md` was made with them.

Edit the wording freely; `test/domain/prompts.test.ts` flags an edit that breaks the contract with the code:
a JSON prompt mentions only fields that exist in the schema and mentions every field the model must fill; the line formats of
`OUTLINE_SYSTEM` and `PART_SYSTEM` still parse.

Changing the wording changes what was measured (measurements in `docs/design/llm.md`): measure again in gomnote-lab before keeping it.
To try without changing code: config `llm.summarySystem` / `llm.refineSystem`. To see the real prompt of one summary run:
`npm run cli -- summarize --trace`.

No prompt hard-codes a domain (marketing, accounting…): the user and the meeting's domain come from `context.ts`
(`profile.about` + the meeting's term groups), appended to the end of the system prompt. See "Domain-neutral prompts" in `docs/design/llm.md`.
