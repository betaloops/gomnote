# Post-meeting pipeline

The order of the steps that turn a recording into notes, progress for the app, VAD.

Design notes: how this part works, why, and the measurements so far.
"not measured yet" / "not tried yet" mark open work. Settled decisions: [../decisions/](../decisions/).

## Stage order

- `src/pipeline/runner.ts` — step 1 end-to-end: **the stage order lives only here** (read top to bottom to see it). Stages are in `src/pipeline/stages/`,
  `src/pipeline/stage.ts` (`RunContext` shared by the stages; `PipelineDeps` = model loading/service calls/audio reading, replaced by fakes in tests),
  `prompt.ts` (layer 1, `sessionPrompt`/`appPrompt`), `asr.ts` (**ASR phase**: the engine lives only inside this function, `finally` stops it),
  `text.ts` (speakers, stash word timestamps, layer 3, final word timestamps), `llm.ts` (**LLM phase**: resolve → load → layer 4 → summary → term
  suggestions → `finally` unloads the model; runs only after the ASR phase has returned, so the RAM ordering is in the code structure), `note.ts` (keep ticks, note
  versions, write .md/.note.json). Stages do not call each other, they only read/write the context. Adding a stage = 1 file/function + 1 line in the list in
  `pipeline/runner.ts`; a stage that needs the LLM is an `LlmStage` (receives the loaded provider). `test/pipeline/pipeline-stages.test.ts` runs the whole order with a fake engine/LLM
  (ASR stops before the LLM loads; an error in any stage still unloads the model; an LLM error still keeps the transcript). Log lines keep their exact text (gomnote-lab reads them).

## Progress for the app

- `src/core/pipeline-events.ts` — `cli run` progress for the app: JSON-lines on fd `<PREFIX>_EVENTS_FD` (the app passes 3), separate from the text log.
  The app turns events into a status line in `app/stage.ts`. `stagePhase` ties each event to the model it runs (`asr` / `speakers` / `lexicon` / `llm`, stored in `AppState.processing.phase`), so the caption under the progress names the right model for the running step (Whisper while recognizing, CAM++ while separating speakers, the LLM model while refining/summarizing). Don't make main scan the text log; new progress = a new event type.
- **Step list** (shows every step the app does, like chatting with Claude; collapses when all are done, click to expand
  it, together with the suggested context): `app/stage.ts` `applyStep` groups events into steps (stable `key`: `asr`, `transcribe-<track>`,
  `speakers`, `lexicon`, `llm-load`, `refine`, `summary`, `note`); an event with the same key updates progress, a new key means the previous step is done.
  Only steps already reached are shown (which step comes next depends on the config, not guessed ahead). The `note` event = all models unloaded, writing the .md.
  Readers ignore unknown `t`, so adding an event type does not break old readers. `ProcessingQueue` keeps steps in `AppState.processing.steps`; when done it writes
  `session.json.run` (`mode`, time, `ok`, `steps`; display only, if broken it is ignored rather than hiding the meeting). Step titles
  are stored in the UI language of that run (like errors in session.json). UI (`renderer/app/meeting.ts`): while creating notes
  = a checklist in a card in the left column (done steps have ✓ and a time, the running step has a spinner, the time ticks every second) + a
  **meeting context** card (the options + scores, the one used, AI-chosen or user-chosen, terms heard; from `session.json`
  `about…`/`heardTerms`); when done it collapses into 1 line "✓ Notes created · N steps · time · context" on the tab, click to expand.
  On error the failed step has ✗ in the error card. Screenshot: `GOMNOTE_SCREENSHOT_VIEW=<id>:processing` (simulates running) / `<id>:steps` (pre-expanded).

## VAD

- `src/domain/vad/` chunker + `src/adapters/vad/` Silero (time map: chunk time → meeting time).
