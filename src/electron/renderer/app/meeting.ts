/** A meeting: header, my notes, summary versions, speakers. */
import { $, B, S } from "./state.js";
import { EMPTY, html, joinHtml, replaceHtml, type Html } from "./html.js";
import {
  HEADPHONE,
  ICON,
  WARN_TEXT,
  banner,
  dayLabel,
  folderOf,
  hhmm,
  minutes,
  statusOf,
  syncMark,
  syncText,
  templateName,
  templateOf,
  templates,
  tr,
} from "./ui.js";
import { ownModelText } from "./lock.js";
import { lineAsk } from "./line-ask.js";
import { tidy } from "./marks.js";
import { setNotes, showsNotes } from "./notes-edit.js";
import { richLines, selected } from "./rich.js";
import { markdown } from "./markdown.js";
import { modelsLaterBar } from "./home.js";
import { renderMain } from "./shell.js";
import { txCard } from "./transcript.js";
import { viewLive } from "./live.js";

// ───────────────────────── meeting ─────────────────────────

export function topMeeting(d: MeetingDetail): Html {
  const s = statusOf(d);
  const back = html`<button class="back" data-action="home" title="${tr("Back (⌘[)")}" aria-label="${tr("Back to home")}">${ICON.back}</button>`;
  const more = html`<button class="btn icon" data-action="more" aria-label="${tr("More")}" title="${tr("More")}">${ICON.more}</button>`;
  if (s === "recording") {
    const p = S.st!.recording!.paused;
    return html`${back}<span class="pill rec${p ? " paused" : ""}"><span class="rec-dot"></span>${p ? tr("Pause") : tr("Recording")}</span><span class="grow"></span>${keepItem(d) ? more : ""}`;
  }
  if (s === "processing" || s === "queued") {
    return html`${back}<span class="pill"><span class="spinner"></span>${s === "queued" ? tr("Waiting") : tr("Creating notes")}</span><span class="grow"></span>${more}`;
  }
  if (s === "failed" && !d.notePath) {
    return html`${back}<span class="pill fail">${tr("Could not create notes")}</span><span class="grow"></span>
      <button class="btn primary" data-action="process">${tr("Retry")}</button>${more}`;
  }
  if (!d.notePath) {
    return html`${back}<span class="pill">${tr("No notes yet")} · ${minutes(d.durationSec)}</span><span class="grow"></span>
      <button class="btn primary" data-action="process">${tr("Create notes")}</button>${more}`;
  }
  return html`${back}<span class="pill ok">${ICON.check}${d.summary ? tr("Summarized") : tr("Transcript ready")} · ${minutes(d.durationSec)}</span>
    <span class="grow"></span>
    <button class="btn" data-action="exportMenu">${ICON.export}${tr("Export")}</button>
    ${more}`;
}

/**
 * "Keep only on this computer" / "Sync this meeting" for the ⋯ menu; null = neither. Also before sync is turned on here, so
 * that a meeting can be kept out from the start.
 */
export function keepItem(d: MeetingDetail): Html | null {
  const st = S.st;
  if (st?.sync?.state !== "on" && st?.features?.sync !== "available" && !d.localOnly) return null;
  if (d.localOnly || d.sync === "excluded" || d.sync === "kept")
    return html`<button data-action="keepHere" data-on="">${tr("Sync this meeting")}</button>`;
  return d.canKeep ? html`<button data-action="keepHere" data-on="1">${tr("Keep only on this computer")}</button>` : null;
}

/** The recording is not here but on the user's other computer: its name. */
export const recordingAway = (d: MeetingDetail): string | null => (d.audio.length ? null : d.recordedOn);

/** One quiet line under the title: date · folder (click to move). Text, not pills; who spoke is the "Người nói" tab. */
function metaOf(d: MeetingDetail): Html {
  const parts = [html`<span>${`${dayLabel(d.createdAt)} · ${hhmm(d.createdAt)}`}</span>`];
  const f = folderOf(d);
  parts.push(
    html`<button class="meta-pick" data-action="folderMenu" title="${tr("Move to another folder")}" aria-haspopup="menu">${f?.name ?? tr("Unfiled")}${ICON.caret}</button>`,
    templateMeta(d),
  );
  if (syncText(d)) parts.push(syncMark(d, true));
  return html`<div class="meta">${joinHtml(parts, html`<span class="dot" aria-hidden="true">·</span>`)}</div>`;
}

/**
 * The template the app suggests (MeetingItem.templateSuggest): a quiet bar with "Use" and ×, while the meeting has no
 * template of its own and the suggestion differs from the one it would use. Never applied without the click.
 */
export function templateSuggestBar(d: MeetingDetail): Html {
  const sug = d.templateSuggest;
  if (summaryShown(d)) return EMPTY; // a finished summary: another template only through "Tóm tắt lại…"
  if (!sug || d.template !== null || sug.id === templateOf(d) || !templates().some((x) => x.id === sug.id)) return EMPTY;
  const name = templateName(sug.id);
  const text =
    sug.from === "recurring"
      ? tr("Earlier meetings at this time used the “{name}” template.", { name })
      : tr("This looks like a “{name}” meeting.", { name });
  return html`<div class="tpl-note tpl-suggest">${ICON.info}<span class="grow">${text}</span><button class="btn" data-action="setTemplate" data-template="${sug.id}">${tr("Use “{name}”", { name })}</button><button class="btn icon" data-action="dismissTemplateSuggest" title="${tr("Dismiss")}" aria-label="${tr("Dismiss")}">${ICON.close}</button></div>`;
}

/**
 * The summary shown: its template, as text (a finished summary is not re-chosen here; another
 * template only through "Tóm tắt lại…" / "Tạo lại ghi chú…", which ask). Before there is one: the picker.
 */
function templateMeta(d: MeetingDetail): Html {
  const v = summaryShown(d);
  if (v)
    return html`<span title="${tr("Summary template")}">${tr("Template: {name}", { name: templateName(v.template, v.templateName) })}</span>`;
  return html`<button class="meta-pick" data-action="templateMenu" title="${tr("Summary template")}" aria-haspopup="menu">${tr("Template: {name}", { name: templateName(templateOf(d)) })}${ICON.caret}</button>`;
}

/** The version shown, when it has a summary and no new run is under way. */
function summaryShown(d: MeetingDetail): MeetingDetail["summaries"][number] | null {
  const v = d.summaries[d.activeSummary];
  const s = statusOf(d);
  return v?.hasSummary && s !== "processing" && s !== "queued" ? v : null;
}

/** Editable title that wraps (an <input> would cut long titles). Plain text only; committed on Enter/blur. */
export const titleInput = (d: MeetingDetail) =>
  html`<h1 class="title-input" id="title" data-was="${d.title}" contenteditable="plaintext-only" spellcheck="false" role="textbox" aria-label="${tr("Meeting title")}">${d.title}</h1>`;

/** Stop button, tray's "Dừng", detection popup: save the notes (the summary reads notes.md), then stop. */
export async function requestStop(): Promise<void> {
  if (!S.st?.recording || S.st.busy) return;
  await flushNotes();
  await B.stop();
}

const NOTES_SAVE_MS = 700;

function notesOf(d: MeetingDetail): NonNullable<typeof S.notes> {
  if (S.notes?.id !== d.id) {
    void flushNotes();
    S.notes = { id: d.id, text: d.myNotes, saved: d.myNotes, dirty: false, saving: null, savedAt: null, failed: false };
  } else if (notesIncoming(d) && document.activeElement?.id !== "myNotes") S.notes.text = S.notes.saved = d.myNotes;
  return S.notes;
}

/** The text on disk is not the one shown, and nothing typed is waiting: it came from another computer. */
export function notesIncoming(d: MeetingDetail): boolean {
  const n = S.notes;
  return !!n && n.id === d.id && !n.dirty && !n.saving && n.saved !== d.myNotes;
}

/** Main holds back what other computers changed in these notes while the cursor is in them. */
export function tellNotesFocus(): void {
  const box = document.hasFocus() && document.activeElement;
  const id = box && box.id === "myNotes" ? (S.notes?.id ?? null) : null;
  if (id === S.notesFocus) return;
  S.notesFocus = id;
  void B.notesFocus(id);
}

function notesStatus(): string {
  if (!S.notes) return "";
  if (S.notes.failed) return tr("Not saved yet, retrying");
  if (S.notes.dirty) return tr("Saving…");
  return S.notes.savedAt ? tr("Saved at {time}", { time: hhmm(new Date(S.notes.savedAt).toISOString()) }) : tr("Saved automatically");
}

/** The editor. `live`: during the meeting. `tab`: the tab above already names it, no heading (by class: keepNotes). */
export function notesBox(d: MeetingDetail, where: "live" | "tab" | "page" = "page"): Html {
  const n = notesOf(d);
  const live = where === "live";
  return html`<section class="notes ${where}" id="notesBox" data-id="${d.id}">
    <div class="sec">${tr("My notes")}</div>
    <div class="notes-wrap"><button id="notesGrip" class="grip" data-action="noteMenu" title="${tr("Drag to move, click for options")}" aria-label="${tr("Line options")}" aria-haspopup="menu" tabindex="-1" hidden>${ICON.grip}</button><div id="myNotes" class="notes-area${n.text ? "" : " empty"}" contenteditable="true" data-rich data-lines role="textbox" aria-multiline="true" spellcheck="false" aria-label="${tr("My notes")}" data-ph="${tr("Write here: key points, decisions, action items…")}">${richLines(n.text)}</div></div>
    <div class="notes-foot"><div class="notes-hint">${
      live
        ? tr(
            "Fed into the summary when you stop: your points end up in the minutes, and names and numbers you type are used to fix misrecognized words.",
          )
        : d.notePath
          ? tr(
              "Included in the .md file (updated as you edit) and fed into the summary. To have the summary use your edits, click “Summarize again” (⋯ menu).",
            )
          : tr("Fed into the summary and the .md file when the notes are created.")
    }</div><span class="notes-status" id="notesStatus" aria-live="polite">${notesStatus()}</span></div>
  </section>`;
}

/** The notes on the page and the cursor in them, before the view is rebuilt. */
export function holdNotes(): { prev: HTMLElement | null; had: { a: [Node, number]; b: [Node, number] } | null } {
  const sel = window.getSelection();
  const typing = document.activeElement?.id === "myNotes" && sel?.anchorNode && sel.focusNode;
  return {
    prev: $("#notesBox"),
    had: typing ? { a: [sel.anchorNode!, sel.anchorOffset], b: [sel.focusNode!, sel.focusOffset] } : null,
  };
}

/**
 * After a rebuild of the view: put the previous editor element back in place of the new one (same
 * meeting), so the caret, undo history and a Vietnamese IME composition survive.
 */
export function keepNotes(held: ReturnType<typeof holdNotes>): void {
  const { prev, had } = held;
  const slot = $("#notesBox");
  if (!prev || !slot || prev === slot || prev.dataset.id !== slot.dataset.id) return;
  const area = prev.querySelector<HTMLElement>("#myNotes");
  prev.className = slot.className;
  if (area && S.notes && !S.notes.dirty && !had && !showsNotes(area, S.notes.text)) setNotes(area, S.notes.text);
  const hint = prev.querySelector(".notes-hint");
  const newHint = slot.querySelector(".notes-hint");
  if (hint && newHint) hint.textContent = newHint.textContent; // live → after the meeting
  slot.replaceWith(prev);
  if (area && had) {
    area.focus({ preventScroll: true });
    window.getSelection()?.setBaseAndExtent(...had.a, ...had.b);
  }
}

function patchNotesStatus(): void {
  const el = $("#notesStatus");
  if (el) el.textContent = notesStatus();
}

/** Save what was typed, if anything changed since the last save. One save at a time. */
export async function flushNotes(): Promise<void> {
  clearTimeout(S.notesTimer);
  const n = S.notes;
  while (n?.saving) await n.saving;
  if (!n?.dirty) return;
  n.saving = saveNotes(n);
  await n.saving;
  if (S.notes === n) patchNotesStatus();
}

/** Never throws: what could not be saved is tried again. */
async function saveNotes(n: NonNullable<typeof S.notes>): Promise<void> {
  const text = n.text;
  n.dirty = false;
  S.notesRev++;
  try {
    const saved = await B.saveNotes(n.id, text, n.saved);
    n.failed = false;
    n.savedAt = Date.now();
    // Another computer's edit is in it too. Typed on since: the next save compares with what was typed, and keeps both.
    const same = n.text === text;
    n.saved = same ? saved : text;
    if (same && saved !== text) showNotes(n, saved);
    if (S.detail?.id === n.id) S.detail.myNotes = n.saved;
  } catch {
    n.dirty = true;
    n.failed = true;
    S.notesTimer = window.setTimeout(() => void flushNotes(), 5000);
  }
  n.saving = null;
  S.notesRev++;
}

/** Put a text in the editor, the cursor after the same words. */
function showNotes(n: NonNullable<typeof S.notes>, text: string): void {
  const before = n.text;
  n.text = text;
  const area = $("#myNotes");
  if (!area || S.notes !== n || !showsNotes(area, before)) return;
  const at = selected(area)?.to;
  const [was, now] = [tidy(before).split("\n"), tidy(text).split("\n")];
  // Lines added above: count from the end; below: from the start.
  const above = !!at && was.slice(0, at.line + 1).some((l, i) => l !== now[i]);
  setNotes(area, text, at && { ...at, line: above ? Math.max(0, at.line + now.length - was.length) : at.line });
}

export function notesTyped(text: string): void {
  if (!S.notes) return;
  S.notes.text = text;
  S.notes.dirty = true;
  S.notes.failed = false;
  patchNotesStatus();
  clearTimeout(S.notesTimer);
  S.notesTimer = window.setTimeout(() => void flushNotes(), NOTES_SAVE_MS);
}

export function viewMeeting(d: MeetingDetail): Html {
  const s = statusOf(d);
  if (s === "recording") return viewLive(d);
  const parts = [html`<div class="split"><div class="doc"><div class="doc-inner">`, titleInput(d), metaOf(d), templateSuggestBar(d)];
  if (s === "processing" || s === "queued") {
    const steps = s === "processing" && S.st?.processing?.id === d.id ? S.st.processing.steps : [];
    if (s === "queued") parts.push(modelsLaterBar());
    parts.push(
      // Processing: the header pill already says "Creating notes" with a spinner; the card is only the steps.
      html`<div class="card">${
        s === "queued"
          ? html`<div class="stage"><span class="spinner"></span><span>${
              S.st?.queueWait
                ? tr("Waiting for the models to download; the notes start by themselves after that.")
                : tr("Waiting for another meeting to finish processing…")
            }</span></div>`
          : stepsList(steps)
      }<p class="stage-note" id="stageNote">${stageNote()}</p></div>`,
    );
    if (d.context) parts.push(html`<div class="card run-ctx">${contextBlock(d.context)}</div>`);
    parts.push(notesBox(d));
  } else if (s === "stopped" && !d.notePath) {
    parts.push(
      html`<div class="card"><h3>${tr("Without notes")}</h3><p>${tr("The recording is saved. Create a transcript and summary from it.")}</p>
      <div class="actions"><button class="btn primary" data-action="process">${tr("Create notes")}</button></div></div>`,
      notesBox(d),
    );
  } else if (s === "failed" && !d.notePath) {
    parts.push(
      html`<div class="card"><h3>${tr("Could not create notes")}</h3><p>${d.error ?? tr("Unknown error.")}</p>${d.run ? stepsList(d.run.steps) : EMPTY}
      <div class="actions"><button class="btn primary" data-action="process">${tr("Retry")}</button><button class="btn" data-action="openLog">${tr("View log")}</button></div></div>`,
      notesBox(d),
    );
  } else {
    parts.push(noteBody(d));
  }
  parts.push(html`</div></div>`, txCard(d), html`</div>`);
  return html`${parts}`;
}

function noteBody(d: MeetingDetail): Html {
  const warns = [...d.captureWarnings.map((w) => WARN_TEXT[w]), ...d.noteWarnings.filter((w) => !HEADPHONE.test(w))];
  const unnamed = d.speakers.filter((x) => !x.named).length;
  if (!d.speakers.length && S.tab === "speakers") S.tab = "summary";
  const hasNotes = !!(S.notes?.id === d.id ? S.notes.text : d.myNotes).trim();
  const tabs = html`<div class="segmented" role="tablist">
        <button role="tab" class="${S.tab === "summary" ? "on" : ""}" data-action="tab" data-tab="summary">${tr("AI summary")}</button>
        <button role="tab" class="${S.tab === "notes" ? "on" : ""}" data-action="tab" data-tab="notes">${tr("My notes")}${
          hasNotes ? html`<span class="dot" title="${tr("With notes")}"></span>` : ""
        }</button>${
          d.speakers.length
            ? html`
        <button role="tab" class="${S.tab === "speakers" ? "on" : ""}" data-action="tab" data-tab="speakers">${tr("Speakers")}${
          unnamed
            ? html`<span class="badge" title="${tr("{n} unnamed voices", { n: unnamed })}">${unnamed}</span>`
            : html`<span class="n">${d.speakers.length}</span>`
        }</button>`
            : ""
        }
      </div>`;
  const foot = d.noteWarnings.some((w) => HEADPHONE.test(w))
    ? html`<div class="doc-foot">${tr("Without headphones, the “Me” track may also contain other people's voices.")}</div>`
    : "";
  return html`${runPanel(d)}${versionsBar(d)}${warns.map(banner)}${tabs}${S.tab === "summary" ? html`${summaryBody(d)}` : S.tab === "notes" ? notesBox(d, "tab") : speakersBody(d)}${foot}`;
}

function summaryBody(d: MeetingDetail): Html {
  if (!d.summary) {
    return html`<div class="card"><h3>${tr("No summary yet")}</h3><p>${
      S.st?.llm.kind !== "none"
        ? tr("The last run did not produce a summary.")
        : tr("No language model for proofreading and summarizing ({reason}). Once it is set up, summarize again.", {
            reason: S.st?.llm.label ?? "",
          })
    } ${tr("The transcript is still in the right column.")}</p>
    <div class="actions"><button class="btn primary" data-action="resummarize">${tr("Summarize again")}</button><button class="btn" data-action="openPane" data-p="models">${tr("AI model settings")}</button></div></div>`;
  }
  return html`<div class="md${d.canEdit ? " editable" : ""}">${markdown(d.summary, summaryPeople(d), {
    lines: d.canEdit,
    edit: S.lineEdit?.id === d.id ? S.lineEdit : null,
    ask: lineAsk(d),
  })}</div>`;
}

/** Names that can own an action item. */
export const summaryPeople = (d: MeetingDetail): string[] => [...d.speakers.map((x) => x.display), ...S.voices.map((v) => v.name)];

// ───────────────────────── steps and context ─────────────────────────

/** "4 s", "3 min 12 s": how long a step (or the run) took. */
export function duration(ms: number): string {
  const sec = Math.max(0, Math.round(ms / 1000));
  if (sec < 60) return tr("{n} s", { n: sec });
  const m = Math.floor(sec / 60);
  const r = sec % 60;
  return r ? tr("{m} min {s} s", { m, s: r }) : tr("{n} min", { n: m });
}

/**
 * Steps of making notes as a checklist (like an assistant showing its work): done ones ticked with their time,
 * the running one with a spinner, a failed one crossed. Only steps reached so far: which come next depends on the setup.
 */
export function stepsList(steps: readonly ProcessingStep[]): Html {
  const now = Date.now();
  const item = (x: ProcessingStep) => {
    const mark =
      x.state === "running"
        ? html`<span class="spinner"></span>`
        : x.state === "failed"
          ? html`<span class="step-mark fail">${ICON.close}</span>`
          : html`<span class="step-mark">${ICON.check}</span>`;
    const ms = (x.endedAt ?? now) - x.startedAt;
    // Under a second says nothing; a running step shows its time once it is long enough to wonder about.
    const took = x.endedAt ? (ms >= 1000 ? duration(ms) : "") : ms > 5000 ? duration(ms) : "";
    return html`<li class="step ${x.state}">${mark}<span class="step-title">${x.title}</span>${
      x.detail ? html`<span class="step-detail">${x.detail}</span>` : EMPTY
    }<span class="grow"></span>${took ? html`<span class="step-time">${took}</span>` : EMPTY}</li>`;
  };
  return html`<ol class="steps" id="runSteps">${steps.length ? steps.map(item) : html`<li class="step running"><span class="spinner"></span><span class="step-title">${tr("Preparing…")}</span></li>`}</ol>`;
}

/** In place, while the notes are made: the checklist follows the steps without rebuilding the view (notes editor). */
export function patchSteps(): void {
  const el = $("#runSteps");
  const p = S.st?.processing;
  if (!el || !p || S.route.view !== "meeting" || S.route.id !== p.id) return;
  replaceHtml(el, stepsList(p.steps));
}

/** The context guessed while recording (live.ts thẻ bối cảnh), read-only: the options, which one was used, terms heard. */
function contextBlock(c: MeetingContext): Html {
  const used = c.about === null ? -1 : c.options.findIndex((o) => o.about === c.about);
  const how =
    c.about === null
      ? tr("You chose none of these, so no context was used.")
      : c.auto
        ? tr("Used the AI's best guess.")
        : tr("You picked this one.");
  const opts = c.options.length
    ? c.options.map(
        (o, i) =>
          html`<li class="ctx-opt static${i === used ? " on" : ""}">${i === used ? ICON.check : EMPTY}<span class="ctx-text">${o.about}</span><span class="ctx-score" title="${tr("How sure the AI is")}">${Math.round(o.score * 100)}%</span></li>`,
      )
    : [html`<li class="ctx-opt static on">${ICON.check}<span class="ctx-text">${c.about ?? ""}</span></li>`];
  return html`<div class="run-sec"><span class="sec">${tr("Meeting context")}</span><span class="run-how">${how}</span></div>
    <ul class="ctx-opts">${opts}</ul>${
      c.heard.length
        ? html`<div class="run-heard"><span class="run-how">${tr("Terms heard:")}</span> ${c.heard.map((t) => html`<span class="run-chip">${t}</span>`)}</div>`
        : EMPTY
    }`;
}

/** After the notes are made: one quiet line ("✓ Notes created · 8 steps · 3 min"), opens to the steps and the context. */
function runPanel(d: MeetingDetail): Html {
  const r = d.run;
  if (!r && !d.context) return EMPTY;
  const open = S.runOpen === d.id;
  const head = r
    ? html`${r.ok ? html`<span class="step-mark">${ICON.check}</span>` : html`<span class="step-mark fail">${ICON.close}</span>`}<span>${
        r.mode === "summary" ? tr("Summarized again") : r.mode === "fresh" ? tr("Notes created again") : tr("Notes created")
      }</span><span class="run-sub">${tr("{n} steps", { n: r.steps.length })} · ${duration(r.endedAt - r.startedAt)}</span>`
    : html`<span>${tr("Meeting context")}</span>`;
  const ctxHint = d.context?.about ? html`<span class="run-sub run-about">· ${d.context.about}</span>` : EMPTY;
  return html`<section class="run${open ? " open" : ""}">
    <button class="run-head" data-action="runToggle" aria-expanded="${open}">${head}${ctxHint}<span class="grow"></span>${ICON.chev}</button>${
      open ? html`<div class="run-body">${r ? stepsList(r.steps) : EMPTY}${d.context ? contextBlock(d.context) : EMPTY}</div>` : EMPTY
    }</section>`;
}

/**
 * The line under the progress: which model the current step runs on (AppState.processing.phase).
 * Before the first step (and while queued) it is about speech recognition, the first and longest step.
 */
export function stageNote(): string {
  const st = S.st;
  switch (st?.processing?.phase) {
    case "speakers":
      return tr("Identifying speakers on this computer (CAM++), from their voices.");
    case "lexicon":
      return tr("Fixing terms from the glossary; no model, takes a moment.");
    case "note":
      return tr("Every model is unloaded; writing the note file.");
    case "llm":
      return st.llm.kind === "local"
        ? tr("Proofreading and summarizing on this computer ({name}).", { name: st.llm.label.replace(/^local:/, "") })
        : tr("Proofreading and summarizing with {name} (cloud).", {
            name:
              st.llm.kind === "claude-code"
                ? `Claude Code (${st.llm.label.replace(/^claude-code:/, "")})`
                : st.llm.kind === "cloud"
                  ? ownModelText("text", st.llm.label)
                  : st.llm.label,
          });
    default:
      return st?.asr.cloud
        ? tr("Transcribing with {name} (cloud); takes about a quarter of the meeting's length.", { name: st.asr.name })
        : tr("Transcribing on this computer ({name}); with large-v3 it takes about a third of the meeting's length.", {
            name: st?.asr.name ?? "Whisper",
          });
  }
}

/** "local:qwen3.5-9b" → "qwen3.5-9b (trên máy)"; the project's own by their name; API models by their id. */
function llmModelText(m: string | null): string {
  if (!m) return tr("Unknown model");
  if (S.st && m.startsWith(`${S.st.appName.toLowerCase()}:`)) return ownModelText("text", m);
  return m.startsWith("local:") ? tr("{model} (on-device)", { model: m.slice(6) }) : m;
}

export function versionLabel(v: MeetingDetail["summaries"][number]): string {
  if (!v.hasSummary) return `${v.llmModel ? llmModelText(v.llmModel) : tr("Transcript only")} · ${tr("no summary")}`;
  // One version per (model, template): the template names it once it is not the general one. One the user edited stays beside them.
  return [llmModelText(v.llmModel), v.template === "general" ? "" : templateName(v.template, v.templateName), v.edited ? tr("edited") : ""]
    .filter(Boolean)
    .join(" · ");
}

/** Versions whose transcript can be compared with the one shown (both kept their own transcript). */
export function cmpTargets(d: MeetingDetail): number[] {
  if (!d.summaries[d.activeSummary]?.ownTranscript) return [];
  return d.summaries.flatMap((v, i) => (i !== d.activeSummary && v.ownTranscript ? [i] : []));
}

/** Compare bar under the transcript header: which version, how much differs, previous / next difference. */
export function cmpBar(d: MeetingDetail): Html {
  if (!S.txCmp) return EMPTY;
  const chips = cmpTargets(d).map(
    (i) =>
      html`<button class="sum-ver${i === S.txCmp!.with ? " on" : ""}" data-action="txCompareWith" data-i="${i}">${versionLabel(d.summaries[i]!)}</button>`,
  );
  const df = S.txCmp.diff;
  const info = S.txCmp.error
    ? S.txCmp.error
    : !df
      ? tr("Comparing…")
      : df.changes
        ? tr("{n} differences · {pct}% of words", {
            n: df.changes,
            pct: Math.max(1, Math.round((df.changedWords / Math.max(1, df.words)) * 100)),
          })
        : tr("The two versions are identical.");
  const nav = df?.changes
    ? html`<button class="icon-btn" data-action="txDiffPrev" aria-label="${tr("Previous difference")}" title="${tr("Previous difference")}">↑</button><button class="icon-btn" data-action="txDiffNext" aria-label="${tr("Next difference")}" title="${tr("Next difference")}">↓</button>`
    : "";
  return html`<div class="tx-cmp">
    <div class="cmp-row"><span class="lbl">${tr("Compare with")}</span>${chips}<span class="grow"></span>
      <button class="icon-btn" data-action="txCompareClose" aria-label="${tr("Stop comparing")}" title="${tr("Stop comparing")}">${ICON.close}</button></div>
    <div class="cmp-row"><span class="info">${info}</span><span class="grow"></span>${nav}</div>
    <div class="legend"><span class="diff">${tr("yellow")}</span> = ${tr("this version differs")} · <span class="diff-gap"></span> = ${tr("only in the other version · hover to see the other version")}</div>
  </div>`;
}

export async function loadCompare(id: string, other: number): Promise<void> {
  S.txCmp = { with: other, diff: null, at: -1 };
  renderMain(true);
  const r = await B.compare(id, other);
  if (!S.txCmp || S.txCmp.with !== other || S.detail?.id !== id) return; // closed or switched meanwhile
  S.txCmp =
    r.ok && r.diff
      ? { with: other, diff: r.diff, at: -1 }
      : { with: other, diff: null, error: r.error ?? tr("Could not compare."), at: -1 };
  renderMain(true);
}

/** Scroll to the previous / next difference in the transcript. */
export function stepDiff(dir: 1 | -1): void {
  if (!S.txCmp) return;
  const all = [...document.querySelectorAll<HTMLElement>("#txBody .diff, #txBody .diff-gap")];
  if (!all.length) return;
  S.txCmp.at = S.txCmp.at < 0 ? (dir === 1 ? 0 : all.length - 1) : (S.txCmp.at + dir + all.length) % all.length;
  for (const e of all) e.classList.remove("cur");
  const el = all[S.txCmp.at]!;
  el.classList.add("cur");
  el.scrollIntoView({ block: "center", behavior: "smooth" });
}

/**
 * One chip per version of the note (one per LLM model and template) once “Tóm tắt lại” used another model or template.
 * A version is a whole run: summary, transcript and speakers switch together.
 */
function versionsBar(d: MeetingDetail): Html {
  if (d.summaries.length < 2) return EMPTY;
  const chips = d.summaries.map((v, i) => {
    const on = i === d.activeSummary;
    const when = v.createdAt ? tr("Created at {time}, {day}", { time: hhmm(v.createdAt), day: dayLabel(v.createdAt).toLowerCase() }) : "";
    const label = versionLabel(v);
    return html`<button class="sum-ver${on ? " on" : ""}" data-action="summaryVersion" data-i="${i}" role="tab" aria-selected="${on}"${
      when ? html` title="${when}"` : ""
    }>${label}</button>`;
  });
  return html`<div class="sum-versions" role="tablist" aria-label="${tr("Note versions by model")}"><span class="lbl">${tr("Version")}</span>${chips}</div>`;
}

/** Voices of this meeting: listen to a sample, give it a name, later meetings recognise it. */
function speakersBody(d: MeetingDetail): Html {
  const noPlay = !!S.st?.recording;
  const rows = d.speakers.map((sp) => {
    const key = `${d.id}/${sp.id}`;
    // A named speaker is a contact (Danh bạ): its title, if any.
    const title = sp.named ? S.voices.find((v) => v.name === sp.display)?.title : "";
    const info = [
      title ?? "",
      tr("{time} speaking", { time: minutes(sp.sec) }),
      sp.auto
        ? `${tr("recognized by voice")}${sp.similarity !== null ? ` (${Math.round(sp.similarity * 100)}%)` : ""}`
        : sp.named
          ? ""
          : tr("unnamed"),
    ].filter(Boolean);
    return html`<div class="spk${sp.named ? "" : " new"}">
        <button class="btn icon play${S.playing?.key === key ? " on" : ""}" data-action="playSpeaker" data-sp="${sp.id}" ${
          !sp.hasClip || noPlay ? "disabled" : ""
        } aria-label="${tr("Play a sample of {name}", { name: sp.display })}" title="${noPlay ? tr("No playback while recording") : tr("Play sample")}">${
          S.playing?.key === key ? "■" : "▶"
        }</button>
        <div class="grow"><b>${sp.display}</b><small>${info.join(" · ")}</small></div>
        <input class="input" data-speaker="${sp.id}" list="voiceNames" maxlength="60" spellcheck="false"
          placeholder="${sp.named ? tr("Edit name") : tr("Name")}" aria-label="${tr("Name of {name}", { name: sp.display })}">
        <button class="btn${sp.named ? "" : " primary"}" data-action="nameSpeaker" data-sp="${sp.id}">${tr("Save")}</button>
      </div>`;
  });
  return html`<p class="spk-intro">${tr("Listen, then name each voice; next time {app} recognizes it. Only voice features are stored, never the audio.", { app: S.st?.appName ?? "app" })}</p>
    <datalist id="voiceNames">${S.voices.map((v) => html`<option value="${v.name}">`)}</datalist>
    <div class="group-card">${rows}</div>`;
}

/**
 * Play a voice sample, or stop it when it is the one playing. Never while recording (quy tắc #2: loopback would capture it).
 * `load` gives the WAV, null = nothing to play. `changed` redraws the buttons: on start, at the end, when it fails.
 */
export async function toggleSample(key: string, load: () => Promise<Uint8Array<ArrayBuffer> | null>, changed: () => void): Promise<void> {
  const was = S.playing?.key;
  stopPlaying();
  if (was === key || S.st?.recording) return changed();
  const from = JSON.stringify(S.route);
  const bytes = await load();
  // Meanwhile: a recording started, the page was left, or another sample was clicked.
  if (S.st?.recording || S.playing || JSON.stringify(S.route) !== from) return;
  if (bytes) {
    const url = URL.createObjectURL(new Blob([bytes], { type: "audio/wav" }));
    const audio = new Audio(url);
    const playing = { audio, url, key };
    S.playing = playing;
    const done = () => {
      if (S.playing !== playing) return;
      stopPlaying();
      changed();
    };
    audio.onended = done;
    audio.onerror = done;
    void audio.play().catch(done);
  }
  changed();
}

export function stopPlaying(): void {
  if (!S.playing) return;
  S.playing.audio.pause();
  URL.revokeObjectURL(S.playing.url);
  S.playing = null;
}
