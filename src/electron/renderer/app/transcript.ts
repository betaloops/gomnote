/** Transcript card: rows, search, doubtful words, version compare. */
import { $, S } from "./state.js";
import { EMPTY, html, setHtml, type Html, type HtmlValue } from "./html.js";
import { findAll } from "./search.js";
import { ICON, TONES, clock, stamp, statusOf, tone, tr } from "./ui.js";
import { asrModelText } from "./shell.js";
import { cmpBar, cmpTargets, recordingAway, versionLabel } from "./meeting.js";
import { ensurePlayer, playerBar } from "./player.js";

// ───────────────────────── transcript card ─────────────────────────

/** The transcript column can be closed: the summary is what is read, the transcript is there to check it. */
const closable = (d: MeetingDetail) => !!d.summary && statusOf(d) !== "recording";

/** The column is closed: timestamps show what was said beside them instead (peek.ts). */
export const hidesTx = (d: MeetingDetail): boolean => closable(d) && S.txFor !== d.id;

/** Opens and closes the column, on the row of the tabs but not one of them: it is read beside any of them. */
export function txToggle(d: MeetingDetail): Html {
  if (!closable(d)) return EMPTY;
  const on = !hidesTx(d);
  return html`<button class="meta-pill tx-toggle${on ? " on" : ""}" data-action="txToggle" aria-pressed="${on}" aria-label="${tr("Transcript")}" title="${on ? tr("Hide transcript") : tr("Show transcript")}">${ICON.transcript}<span>${tr("Transcript")}</span></button>`;
}

export function txHead(title: string, compare = false, close = false): Html {
  const cmp = compare
    ? html`<button class="tx-cmp-btn" data-action="txCompare" title="${tr("Highlight differences from another version's transcript")}">${tr("Compare")}</button>`
    : "";
  const search =
    S.txQuery === null
      ? html`<span class="grow"></span>${cmp}<button class="icon-btn" data-action="txSearch" aria-label="${tr("Search the transcript")}" title="${tr("Search (⌘F)")}">${ICON.search}</button>${
          close
            ? html`<button class="icon-btn" data-action="txToggle" aria-label="${tr("Hide transcript")}" title="${tr("Hide transcript")}">${ICON.close}</button>`
            : ""
        }`
      : html`<input id="txSearch" class="tx-search" placeholder="${tr("Search the transcript")}" value="${S.txQuery}" spellcheck="false">
         <span class="tx-search-count" id="txCount"></span>
         <button class="icon-btn" data-action="txSearchClose" aria-label="${tr("Close search")}">${ICON.close}</button>`;
  return html`<div class="tx-head">${S.txQuery === null ? html`<span class="t">${title}</span>` : ""}${search}</div>`;
}

export function txCard(d: MeetingDetail): Html {
  const s = statusOf(d);
  ensurePlayer(d);
  const body = d.segments.length
    ? txRows(d.segments, d.speakers)
    : html`<div class="tx-empty">${
        s === "processing" || s === "queued"
          ? tr("The transcript appears here once processing is done.")
          : d.notePath
            ? tr("Nothing in the recording could be transcribed.")
            : tr("No transcript yet.")
      }</div>`;
  const foot = [
    d.asrModel ? asrModelText(d.asrModel) : recordingAway(d) ? "" : tr("Recording stored on this computer"),
    d.llmModel ? tr("summary: {model}", { model: d.llmModel }) : "",
  ]
    .filter(Boolean)
    .join(" · ");
  // A version recorded before transcripts were kept per version shows the newest transcript.
  const shared =
    d.summaries[d.activeSummary]?.ownTranscript === false
      ? html`<div class="tx-note">${tr("This version predates per-version transcripts: showing the transcript of the latest run.")}</div>`
      : "";
  const canCmp = cmpTargets(d).length > 0;
  if (S.txCmp && !canCmp) S.txCmp = null;
  return html`<aside class="tx">${txHead(`Transcript`, canCmp && !S.txCmp, closable(d) && s !== "processing" && s !== "queued")}${contextPanel(d)}${shared}${cmpBar(d)}
    <div class="tx-body" id="txBody">${body}</div>
    ${playerBar(d)}
    <div class="tx-foot"><span class="gdot"></span><span>${foot}</span></div></aside>`;
}

/**
 * The context guessed while recording (live.ts contextLine), read-only.
 * Beside the transcript, as only the speech recognizer reads it (tầng 1); closed, it is a label without the sentence,
 * which would read as what the whole meeting was about.
 */
function contextPanel(d: MeetingDetail): Html {
  const c = d.context;
  if (!c) return EMPTY;
  const open = S.ctxOpen === d.id;
  return html`<section class="tx-ctx${open ? " open" : ""}">
    <button class="run-head" data-action="ctxToggle" aria-expanded="${open}"><span>${tr("Context used for speech recognition")}</span><span class="grow"></span>${ICON.chev}</button>${
      open ? html`<div class="run-body">${contextBlock(c)}</div>` : EMPTY
    }</section>`;
}

/** A few lines of text: the sentence used, the terms heard. The options not used are in the tooltip. */
function contextBlock(c: MeetingContext): Html {
  const others = c.options.filter((o) => o.about !== c.about).map((o) => `${o.about} (${Math.round(o.score * 100)}%)`);
  const tip = others.length ? html` title="${tr("Not used: {list}", { list: others.join("; ") })}"` : "";
  const score = c.options.find((o) => o.about === c.about)?.score;
  const how = [c.auto ? tr("AI's pick") : tr("your pick"), score === undefined ? "" : `${Math.round(score * 100)}%`]
    .filter(Boolean)
    .join(" · ");
  const heard = c.heard.join(", ");
  return html`<p${tip}>${
    c.about === null
      ? tr("You chose none of these, so no context was used.")
      : html`<span class="ctx-used">${c.about}</span> <span class="ctx-how">(${how})</span>`
  }</p>${heard ? html`<p class="ctx-heard" title="${heard}">${tr("Terms heard:")} ${heard}</p>` : EMPTY}`;
}

export function highlight(text: string, q: string): Html {
  const out: HtmlValue[] = [];
  let i = 0;
  for (const [from, to] of findAll(text, q)) {
    out.push(text.slice(i, from), html`<mark>${text.slice(from, to)}</mark>`);
    i = to;
  }
  out.push(text.slice(i));
  return html`${out}`;
}

/**
 * Words the ASR engine was unsure of, underlined. Words below this are shown; note.json keeps
 * up to DOUBT_KEEP (0.8, src/domain/asr/confidence.ts). Tune against a reference transcript
 * (precision/recall, gomnote-lab).
 */
const DOUBT_SHOW = 0.5;

/** Same rule as src/domain/asr/confidence.ts doubtRanges (renderer scripts cannot import it). */
export function doubtRanges(text: string, doubts: Seg["doubt"]): { from: number; to: number; p: number }[] {
  const wordy = (ch: string | undefined) => !!ch && /[\p{L}\p{N}]/u.test(ch);
  const out: { from: number; to: number; p: number }[] = [];
  let cursor = 0;
  for (const d of doubts ?? []) {
    if (!d.w) continue;
    for (let i = text.indexOf(d.w, cursor); i >= 0; i = text.indexOf(d.w, i + 1)) {
      if (wordy(text[i - 1]) || wordy(text[i + d.w.length])) continue;
      out.push({ from: i, to: i + d.w.length, p: d.p });
      cursor = i + d.w.length;
      break;
    }
  }
  return out;
}

/** A paragraph's text: search matches marked, doubtful words underlined. */
function paraText(s: Seg, q: string): Html {
  if (S.txCmp?.diff && S.detail) return diffText(s, q, S.txCmp.diff, versionLabel(S.detail.summaries[S.txCmp.with]!));
  const ranges = doubtRanges(s.text, s.doubt).filter((r) => r.p < DOUBT_SHOW);
  if (!ranges.length) return highlight(s.text, q);
  const out: Html[] = [];
  let i = 0;
  for (const r of ranges) {
    out.push(highlight(s.text.slice(i, r.from), q));
    const pct = Math.round(r.p * 100);
    out.push(
      html`<span class="doubt" title="${tr("Uncertain word (confidence {pct}%)", { pct })}">${highlight(s.text.slice(r.from, r.to), q)}</span>`,
    );
    i = r.to;
  }
  out.push(highlight(s.text.slice(i), q));
  return html`${out}`;
}

/** A paragraph compared with another version: changed words highlighted, the other version in the tooltip. */
function diffText(s: Seg, q: string, df: TranscriptDiff, other: string): Html {
  const marks = df.marks[s.id];
  if (!marks?.length) return highlight(s.text, q);
  const out: Html[] = [];
  let i = 0;
  for (const m of marks) {
    out.push(highlight(s.text.slice(i, m.from), q));
    if (m.from === m.to) {
      out.push(
        html`<span class="diff-gap" title="${tr("Only in {version}: {text}", { version: other, text: m.other })}" aria-label="${tr("{version} also has: {text}", { version: other, text: m.other })}"></span>`,
      );
    } else {
      const tip = m.other
        ? tr("{version}: {text}", { version: other, text: m.other })
        : tr("{version} does not have this part", { version: other });
      out.push(html`<span class="diff" title="${tip}">${highlight(s.text.slice(m.from, m.to), q)}</span>`);
    }
    i = m.to;
  }
  out.push(highlight(s.text.slice(i), q));
  return html`${out}`;
}

/** Colours of the speakers in turn, neighbours far apart; the green last, as it is close to that of "Me". */
const TONE_ORDER = [0, 3, 2, 5, 7, 6, 4, 1];

/**
 * Transcript as speaker turns: a header (name, time) per turn, then one paragraph per
 * segment. A turn that runs on gets a time line again after ≥ 30s, so long turns stay navigable.
 */
export function txRows(segs: Seg[], speakers: SpeakerView[], live = false): Html {
  const q = (S.txQuery ?? "").trim();
  const names = new Map(speakers.map((x) => [x.id, x.display]));
  // One colour per person (app.css .tone0…), by place in the speaker list so two speakers of the same
  // meeting never share one. "Me" keeps its own colour; a track with nobody identified stays grey.
  const tones = new Map(speakers.map((x, i) => [x.id, TONE_ORDER[i % TONES]]));
  // Live there is no list yet: by who was recognized first.
  for (const s of segs)
    if (!s.speaker && s.hint && !tones.has(`~${s.hint.name}`)) tones.set(`~${s.hint.name}`, TONE_ORDER[tones.size % TONES]);
  const shown = q ? segs.filter((s) => findAll(s.text, q).length > 0) : segs;
  // Click a paragraph to hear it (finished meetings with audio; not the live transcript).
  const seekable = !live && !!S.player && !S.player.error && S.detail?.id === S.player.id && !S.st?.recording;
  if (!shown.length) return html`<div class="tx-empty">${q ? tr("No matching passages.") : ""}</div>`;
  const out: Html[] = [];
  let prev: string | null = null;
  let stampedAt = -Infinity;
  shown.forEach((s, i) => {
    const hint = !s.speaker ? s.hint : undefined;
    const who =
      (s.speaker && names.get(s.speaker)) || hint?.name || (s.track === "me" ? tr("Me") : s.track === "them" ? tr("Them") : tr("Speakers"));
    const whoKey = `${s.track}/${s.speaker ?? (hint ? `~${hint.name}` : "")}`;
    if (q || whoKey !== prev) {
      if (prev !== null) out.push(html`</div>`);
      // Live name from a saved voice: tentative, the note names speakers again after the meeting.
      const tag = hint
        ? html`<span class="hint" title="${tr("Recognized from a saved voice ({pct}% match). Final names come after recording stops.", { pct: Math.round(hint.similarity * 100) })}">${tr("by voice")}</span>`
        : "";
      const colour =
        s.track === "me"
          ? ""
          : s.speaker
            ? ` tone${tones.get(s.speaker) ?? tone(s.speaker)}`
            : hint
              ? ` tone${tones.get(`~${hint.name}`)}`
              : "";
      out.push(
        html`<div class="turn ${s.track}${colour}"><div class="turn-head"><b>${who}</b>${tag}<span class="at">${clock(s.start)}</span></div>`,
      );
      stampedAt = s.start;
    } else if (s.start - stampedAt >= 30) {
      out.push(html`<div class="turn-at">${clock(s.start)}</div>`);
      stampedAt = s.start;
    }
    prev = whoKey;
    // Near-live: the newest paragraph may still grow. Real-time: only tentative text is dimmed.
    const realtime = S.st?.recording?.live.mode === "realtime";
    const pending = s.partial || (live && !realtime && i === shown.length - 1);
    const cls = [
      pending ? (s.partial ? "pending partial" : "pending") : "",
      S.activeAt === s.start ? "active" : "",
      seekable && S.heard.has(s.id) ? "heard" : "",
    ]
      .filter(Boolean)
      .join(" ");
    const seek = seekable ? html` data-action="playFrom" title="${tr("Play from here")}"` : "";
    out.push(html`<p class="para${cls ? ` ${cls}` : ""}" data-start="${s.start}" data-seg="${s.id}"${seek}>${paraText(s, q)}</p>`);
  });
  out.push(html`</div>`);
  return html`${out}`;
}

/** Same rule as domain/output/todos.ts setTodo (renderer scripts cannot import it). */
export function flipTodo(summary: string, index: number, done: boolean): string {
  let n = -1;
  return summary
    .split("\n")
    .map((l) => {
      const m = /^(\s*[-*•]\s+)\[([ xX])\](\s+.*)$/.exec(l);
      if (!m || ++n !== index) return l;
      return `${m[1]}[${done ? "x" : " "}]${m[3]}`;
    })
    .join("\n");
}

const todoTexts = (summary: string) => summary.split("\n").flatMap((l) => /^\s*[-*•]\s+\[[ xX]\](\s+.*)$/.exec(l)?.[1]?.trim() ?? []);

/** Words of action item `index`, as domain/output/todos.ts listTodos reads them. */
export const todoText = (summary: string, index: number): string => todoTexts(summary)[index] ?? "";

/** Where the item with these words is now; -1 = gone. */
export function todoIndex(summary: string, index: number, text: string): number {
  const all = todoTexts(summary);
  return all[index] === text ? index : all.indexOf(text);
}

/** Plain-text transcript for the clipboard: one line per segment, "[hh:mm:ss] Tên: lời". */
export function transcriptText(d: MeetingDetail): string {
  const names = new Map(d.speakers.map((x) => [x.id, x.display]));
  return d.segments
    .map((s) => {
      const who = (s.speaker && names.get(s.speaker)) || (s.track === "me" ? tr("Me") : s.track === "them" ? tr("Them") : "");
      return `[${stamp(s.start)}] ${who ? `${who}: ` : ""}${s.text}`;
    })
    .join("\n");
}

/** Re-render only the transcript list (search typing must keep the input's focus). */
export function renderTx(): void {
  const el = $("#txBody");
  if (!el) return;
  const rec = !!(S.st?.recording && S.route.view === "meeting" && S.route.id === S.st.recording.id);
  // Live: only the list is replaced, so its classes (caret: listening/speaking) stay.
  if (rec) setHtml($("#txList") ?? el, liveRows());
  else if (S.detail?.segments.length) setHtml(el, txRows(S.detail.segments, S.detail.speakers));
  const c = $("#txCount");
  if (c) c.textContent = S.txQuery?.trim() ? tr("{n} passages", { n: el.querySelectorAll(".para").length }) : "";
}

export function liveRows(): Html {
  const partials: Seg[] = Object.entries(S.livePartials).map(([track, p]) => ({
    id: `partial-${track}`,
    track: track as SegTrack,
    start: p.start,
    end: p.start,
    text: p.text,
    partial: true,
  }));
  const all = [...S.liveSegs, ...partials];
  if (!all.length) {
    const soon =
      S.st?.recording?.live.mode === "realtime"
        ? tr("The first lines of the transcript appear in a few seconds.")
        : tr("The first lines of the transcript appear in about a minute.");
    return html`<div class="tx-empty">${soon}</div>`;
  }
  // Tentative text sorts after final text of the same moment.
  return txRows(
    all.sort((a, b) => a.start - b.start || Number(!!a.partial) - Number(!!b.partial)),
    [],
    true,
  );
}
