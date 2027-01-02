/** The meeting being recorded: recorder bar, context, live transcript, status. */
import { $, B, S } from "./state.js";
import { EMPTY, html, replaceHtml, setHtml, type Html } from "./html.js";
import { ICON, LOCALE, WARN_TEXT, banner, clock, statusOf, templateIcon, templateName, templateOf, toast, tr } from "./ui.js";
import { asrWhere, renderMain } from "./shell.js";
import { metaOf, notesBox, notesFoot, templateSuggestBar, titleInput } from "./meeting.js";
import { liveRows, txHead } from "./transcript.js";

// ───────────────────────── recording ─────────────────────────

/**
 * Recording screen. Left: title, date and folder with the recorder at the end of their row, the user's own notes, terms heard.
 * Right: live transcript. Status ticks re-render only what is around the notes editor (patchLive), never the editor.
 */
export function viewLive(d: MeetingDetail): Html {
  return html`<div class="split" data-live="${d.id}"><div class="doc"><div class="doc-inner">
    <div id="liveTop">${liveTop(d)}</div>
    ${notesBox(d, "live")}
    <div id="liveTerms">${liveTerms()}</div>
    <p class="live-foot">${tr("Wear headphones, turn off music and notifications, and let everyone know you are recording. Closing the window keeps recording.")}</p>
    ${notesFoot(d)}
  </div></div>${liveAside()}</div>`;
}

/** Same live meeting already on screen: update around the notes editor instead of rebuilding it. */
export function patchLive(d: MeetingDetail): boolean {
  if (statusOf(d) !== "recording" || !$(`.split[data-live="${CSS.escape(d.id)}"]`)) return false;
  const top = $("#liveTop");
  const terms = $("#liveTerms");
  const bar = $("#recBar");
  const aside = $(".split[data-live] > aside.tx");
  if (!top || !terms || !bar || !aside) return false;
  // Typing the title: leave that part alone until the next change, but for the recorder.
  if (document.activeElement?.id !== "title") setHtml(top, liveTop(d));
  else replaceHtml(bar, recorder());
  setHtml(terms, liveTerms());
  replaceHtml(aside, liveAside());
  return true;
}

function liveTop(d: MeetingDetail): Html {
  const r = S.st!.recording!;
  return html`${titleInput(d)}${metaOf(d, html`<span class="doc-end">${recorder()}</span>`)}${templateSuggestBar(d)}${r.warnings.map((w) => banner(WARN_TEXT[w]))}${liveBanner(r.live)}`;
}

function liveTerms(): Html {
  const r = S.st!.recording!;
  return termsCard(r.termHints ?? [], r.termsAdded ?? []);
}

/**
 * Terms heard in the meeting (app/live-terms.ts), found in code. Those heard for sure are already in this meeting's
 * hint sentence (chips; ✕ = "not that"). The unsure ones, at most 3, ask: "Heard X: is it Y?" or "new term?", with
 * Yes / No. Unanswered: a similar word is used once heard often enough; a new term never goes into the hint sentence
 * (lab #2, #3), "Yes" only sends it to the review queue after the meeting.
 */
function termsCard(hints: LiveTermView[], added: LiveTermView[]): Html {
  if (!hints.length && !added.length) return EMPTY;
  const said = (h: LiveTermView) =>
    [h.inNotes ? tr("in your notes") : "", h.count ? tr("heard {n} times", { n: h.count }) : ""].filter(Boolean).join(" · ");
  const row = (h: LiveTermView) => {
    const where = said(h);
    const what =
      h.kind === "similar"
        ? html`${tr("Heard “{heard}”: is it", { heard: h.heard ?? "" })} <b>${h.term}</b>?`
        : html`<b>${h.term}</b> <span class="lt-kind">${h.kind === "known" ? tr("in your library") : tr("a new term?")}</span>`;
    const yes =
      h.kind === "new"
        ? html`<button class="btn" data-action="liveTermLater" data-key="${h.key}" title="${tr("New terms go to the review queue after the meeting: put in the hint sentence mid-meeting, they make recognition worse.")}">${tr("Yes")}</button>`
        : html`<button class="btn primary" data-action="liveTermUse" data-key="${h.key}" title="${tr("Into the hint sentence from the next part of the transcript")}">${tr("Yes")}</button>`;
    return html`<div class="lt-row" title="${h.quote ? `“${h.quote}”` : ""}">
      <span class="lt-what">${what}${where ? html` <span class="lt-where">· ${where}</span>` : ""}</span>
      ${yes}
      <button class="btn" data-action="liveTermSkip" data-key="${h.key}" aria-label="${tr("Not “{term}”", { term: h.heard ?? h.term })}">${tr("No")}</button>
    </div>`;
  };
  const chip = (h: LiveTermView) => {
    const tip = [h.heard ? tr("Heard as “{heard}”", { heard: h.heard }) : "", said(h), h.quote ? `“${h.quote}”` : ""]
      .filter(Boolean)
      .join(" · ");
    return html`<span class="lt-chip" title="${tip}">${h.term}<button class="lt-x" data-action="liveTermReject" data-key="${h.key}" aria-label="${tr("Not “{term}”: take it out", { term: h.term })}" title="${tr("Not this term: take it out")}">×</button></span>`;
  };
  return html`<section class="lterms" aria-label="${tr("Terms heard")}">
    ${added.length ? html`<div class="lt-chips"><span class="lt-head" title="${tr("In the hint sentence for the rest of this meeting")}">${tr("Terms heard")}</span>${added.map(chip)}</div>` : EMPTY}
    ${hints.slice(0, 3).map(row)}
  </section>`;
}

/**
 * What the meeting is about, guessed from the transcript so far (app/live-context.ts): nothing to type. One line in the
 * transcript card, with the guess in use (a wrong one must be seen to be corrected); it opens to the guesses, best
 * first, and the sentence sent. The best is used without a click, and guessed again a few times until the user picks
 * (the one in use too: it then stays). Picking another (or none) changes the hint sentence from the next part of the
 * transcript, and closes the list.
 */
function contextLine(r: NonNullable<AppState["recording"]>): Html {
  const c = r.context;
  if (!c || c.reason === "no-prompt" || c.reason === "disabled") return EMPTY;
  const opts = r.aboutOptions ?? [];
  const chosen = opts.findIndex((o) => o.about === r.about);
  const pct = (score: number) => html`<span class="ctx-score" title="${tr("How sure the AI is")}">${Math.round(score * 100)}%</span>`;
  // [on the closed line, in full when open]
  const [short, full] = opts.length
    ? [
        chosen >= 0 ? opts[chosen]!.about : tr("not used"),
        r.aboutAuto
          ? c.state === "waiting" || c.state === "guessing"
            ? tr("The best one is in use, guessed again later. Pick one to keep it.")
            : tr("The most likely one is in use. Pick another if it is wrong.")
          : chosen >= 0
            ? tr("Your pick is in use.")
            : tr("None in use: the hint sentence uses the terms heard."),
      ]
    : c.state === "guessing"
      ? [tr("guessing…"), tr("Guessing what the meeting is about…")]
      : c.reason === "no-api"
        ? [
            tr("not guessed"),
            tr("Guessing it needs a text model in the cloud. With the text model on this computer, nothing is sent for it."),
          ]
        : c.reason === "gave-up"
          ? [tr("not clear enough"), tr("Not clear enough to guess: the hint sentence uses the terms heard")]
          : c.tries
            ? [tr("not clear yet"), tr("Not clear yet: guessing again as the meeting goes on")]
            : [tr("guessed after a few minutes"), tr("Guessed from the first minutes of the meeting (about 4)")];
  const opt = (i: number, text: string, score?: number) =>
    html`<button class="ctx-opt${i === chosen ? " on" : ""}" data-action="aboutPick" data-index="${i}" aria-pressed="${i === chosen}">
      <span class="ctx-text">${text}</span>${score === undefined ? EMPTY : pct(score)}${i === chosen ? ICON.check : EMPTY}</button>`;
  const open = S.ctxOpen === r.id;
  const body = html`<div class="run-body"><p class="ctx-how">${full}</p>${
    opts.length
      ? html`<div class="ctx-opts" role="group" aria-label="${tr("Meeting context")}">${opts.map((o, i) => opt(i, o.about, o.score))}${opt(-1, tr("None of these"))}</div>`
      : EMPTY
  }${r.prompt ? html`<p class="ctx-how">${tr("Sent to the recognizer:")} <q>${r.prompt}</q></p>` : EMPTY}</div>`;
  return html`<section class="tx-ctx${open ? " open" : ""}">
    <button class="run-head" data-action="ctxToggle" aria-expanded="${open}"><span>${tr("Context:")}</span><span class="ctx-now${chosen >= 0 ? " ctx-used" : ""}" title="${short}">${short}</span>${
      chosen >= 0 ? pct(opts[chosen]!.score) : EMPTY
    }<span class="grow"></span>${ICON.chev}</button>${open ? body : EMPTY}</section>`;
}

/** A guessed context picked (or none: -1). */
export async function pickAbout(index: number): Promise<void> {
  const id = S.st?.recording?.id;
  if (!id) return;
  const r = await B.chooseAbout(id, index);
  if (!r.ok) return toast(tr("That suggestion is gone."), 3000);
  S.ctxOpen = null;
  renderMain(true);
}

export async function liveTermAct(action: "liveTermUse" | "liveTermSkip" | "liveTermLater" | "liveTermReject", key: string): Promise<void> {
  const r =
    action === "liveTermReject"
      ? await B.rejectLiveTerm(key)
      : action === "liveTermUse"
        ? await B.useLiveTerm(key)
        : action === "liveTermLater"
          ? await B.laterLiveTerm(key)
          : await B.dismissLiveTerm(key);
  if (!r.ok) toast(tr("That suggestion is gone."), 3000);
}

const lagText = (l: LiveStatus) =>
  l.latencyMs !== undefined ? ` · ${tr("~{n} seconds behind", { n: Math.max(1, Math.round(l.latencyMs / 1000)) })}` : "";

const METER = html`<span class="meter" aria-hidden="true"><i></i><i></i><i></i><i></i></span>`;

/** Below this it is background noise (level: RMS, −60…0 dBFS as 0…1). */
const SOUND = 0.35;

/** 10 times a second: the bars (the louder of the two tracks), and whether someone is speaking. */
export function patchLevels(l: { me: number; them: number }): void {
  const v = Math.max(l.me, l.them);
  const el = $("#recLevel");
  el?.classList.toggle("on", v > SOUND);
  el?.style.setProperty("--level", String(Math.max(0, Math.min(1, (v - 0.25) / 0.6))));
  if (v > SOUND) S.lastSpeechAt = Date.now();
  $("#txList.listening")?.classList.toggle("speaking", speakingNow());
}

/**
 * Stopped, no notes yet: what can come next. Resume is the recorder's own frame (.rec-slot: same place, same size), so
 * stopping and going on only change what is in it (the time stays, the red dot is where the stop button was); "Create notes" comes in to its left. Nothing happens by itself: the
 * break can be a lunch, with the computer closed.
 */
export function stoppedBar(d: MeetingDetail): Html {
  const time = clock(d.durationSec);
  const go = d.canContinue
    ? html`<button class="rec-slot resume${d.durationSec >= 3600 ? " long" : ""}" data-action="continueRecording" ${S.st?.busy || S.st?.recording ? "disabled" : ""} title="${tr("Record on into this meeting; the break is left out")}"><b>${time}</b><span class="rec-go">${tr("Resume")}<span class="wdot"></span></span></button>`
    : html`<b class="stopped-at" title="${tr("Stopped at {time}", { time })}">${time}</b>`;
  const name = templateName(d.autoTemplate ?? templateOf(d));
  return html`<span class="doc-end"><span class="btn-split"><button class="btn primary" data-action="process" title="${tr("With the template {name}", { name })}">${ICON.sparkle}${tr("Create notes")}</button><button class="btn primary" data-action="createMenu" aria-haspopup="menu" aria-label="${tr("Create notes with template")}" title="${tr("Create notes with template")}">${ICON.caret}</button></span>${go}</span>`;
}

/** Under the notes of a stopped meeting: the template its summary will have. */
export function stoppedTemplate(d: MeetingDetail): Html {
  // The template is said before the button is pressed; the general one goes without saying.
  const id = d.autoTemplate ?? templateOf(d);
  const name = templateName(id);
  return id === "general"
    ? EMPTY
    : html`<button class="rec-tpl" data-action="createMenu" aria-haspopup="menu" title="${tr("Create notes with template")}">${templateIcon(id)}<span><b>${name}</b>${d.autoTemplate ? html` · ${tr("template picked from what was said")}` : ""}</span>${ICON.caret}</button>`;
}

/**
 * Time, level, stop. The bars move with the sound of either side (patchLevels); a side that is not heard has its own warning.
 * Until the devices are open it says so instead: a running clock would mean "you are being recorded".
 */
function recorder(): Html {
  if (S.st?.busy === "starting") return html`<div class="rec-slot wait" id="recBar" role="status">${tr("Opening the mic…")}</div>`;
  const t = clock((Date.now() - S.st!.recording!.startedAt) / 1000);
  const stopping = S.st?.busy === "stopping";
  return html`<div class="rec-slot" id="recBar"><b id="timer">${t}</b><span class="lv" id="recLevel" title="${stopping ? tr("Stopping…") : tr("Sound being recorded, yours and theirs")}">${METER}</span><button class="round stop" data-action="stop" ${S.st?.busy ? "disabled" : ""} aria-label="${tr("Stop recording")}" title="${tr("Stop: you can continue later, or create the notes")}">${ICON.stop}</button></div>`;
}

function liveAside(): Html {
  const r = S.st!.recording!;
  const l = r.live;
  // Devices opening, then the worker: not known yet whether there will be a live transcript, so nothing is said about it.
  const waiting = l.mode === "off" && !l.reason;
  const foot =
    l.mode === "realtime"
      ? html`<span class="gdot"></span><span>${tr("Live")}${lagText(l)} · ${tr("transcribing {where}", { where: asrWhere(l.asr) })}</span>`
      : l.mode === "near-live"
        ? html`<span class="gdot"></span><span>Near-live${lagText(l)} · ${tr("transcribing {where}", { where: asrWhere(l.asr) })}</span>`
        : l.mode === "degraded"
          ? html`<span class="gdot warn"></span><span>${tr("Live transcript paused · still recording")}</span>`
          : l.reason === "models"
            ? html`<span class="gdot off"></span><span>${tr("Transcript comes once the models are downloaded")}</span>`
            : waiting
              ? EMPTY
              : html`<span class="gdot off"></span><span>${tr("Transcript comes with the notes")}</span>`;
  const body =
    l.mode === "off" && !(waiting && S.liveSegs.length)
      ? html`<div class="tx-empty">${
          l.reason === "models"
            ? tr(
                "Recording normally. The speech recognition model is not downloaded yet (the download waits while you record, to keep your call smooth): the transcript and summary are made when you create the notes, once it is downloaded.",
              )
            : waiting
              ? ""
              : tr("The transcript and summary come when you create the notes.")
        }</div>`
      : html`<div id="txList" class="${listClass(r)}">${liveRows()}</div>`;
  return html`<aside class="tx">${txHead(tr("Live transcript"))}${contextLine(r)}
    <div class="tx-body" id="txBody">${body}</div><div class="tx-foot">${foot}</div></aside>`;
}

/**
 * Caret blinking after the newest text of the live transcript (CSS ::after on the last
 * paragraph, or on the empty-state line): the app is listening and recognizing. Only while
 * recording with live transcription on (not degraded). Accent and quicker while a
 * track has speech (levels), dim and slower in silence. Visual only (no sound, quy tắc #2).
 */
function listClass(r: NonNullable<AppState["recording"]>): string {
  if (r.live.mode !== "near-live" && r.live.mode !== "realtime") return "";
  return speakingNow() ? "listening speaking" : "listening";
}

export const speakingNow = () => Date.now() - S.lastSpeechAt < 1500;

/** Near-live state. Degraded = the machine could not keep up: shown, never silent. */
function liveBanner(l: NonNullable<AppState["recording"]>["live"]): Html {
  if (l.mode === "degraded" && l.reason?.startsWith("soniox")) {
    return banner(
      tr(
        "Live transcript paused: cannot connect to Soniox ({error}). Recording continues in full; the app reconnects by itself and the missed part is transcribed after the meeting.",
        { error: l.reason.replace(/^soniox: /, "") },
      ),
    );
  }
  if (l.mode === "degraded") {
    const why = l.reason?.startsWith("ram")
      ? tr("not enough free RAM to load the speech recognition model")
      : l.reason === "latency"
        ? `${l.asr?.cloud ? tr("{name} cannot keep up", { name: l.asr.name }) : tr("this computer cannot keep up")} ${tr("(transcript {n} minutes behind)", { n: Math.round((l.latencyMs ?? 0) / 60000) })}`
        : l.asr?.cloud
          ? tr("{name} failed", { name: l.asr.name })
          : tr("the speech recognition model failed");
    const at = l.recoversAt ? new Date(l.recoversAt).toLocaleTimeString(LOCALE, { hour: "2-digit", minute: "2-digit" }) : "";
    return banner(
      `${tr("Live transcript paused: {why}. Recording continues in full; this part is transcribed after the meeting.", { why })}${at ? ` ${tr("Retrying at {time}.", { time: at })}` : ""}`,
    );
  }
  if (l.mode === "near-live" && l.latencyMs !== undefined && l.latencyMs > 90_000) {
    return banner(tr("The transcript is {n} seconds behind.", { n: Math.round(l.latencyMs / 1000) }));
  }
  return EMPTY;
}
