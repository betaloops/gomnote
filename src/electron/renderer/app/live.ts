/** The meeting being recorded: live transcript, level meter, status. */
import { $, B, S, WAVE, levels } from "./state.js";
import { EMPTY, html, replaceHtml, setHtml, type Html } from "./html.js";
import {
  ICON,
  LOCALE,
  WARN_TEXT,
  banner,
  clock,
  dayLabel,
  folderOf,
  folders,
  hhmm,
  statusOf,
  templateName,
  templateOf,
  toast,
  tr,
  syncMark,
} from "./ui.js";
import { asrWhere, renderMain } from "./shell.js";
import { notesBox, templateSuggestBar, titleInput } from "./meeting.js";
import { liveRows, txHead } from "./transcript.js";

// ───────────────────────── recording ─────────────────────────

/**
 * Recording screen. Left: title, the folder picker, then the user's own notes. Right: live transcript.
 * Status ticks re-render only #liveTop and the transcript card (patchLive), never the notes editor.
 */
export function viewLive(d: MeetingDetail): Html {
  return html`<div class="split" data-live="${d.id}"><div class="doc"><div class="doc-inner">
    <div id="liveTop">${liveTop(d)}</div>
    ${notesBox(d, "live")}
    <ul class="live-foot">
      <li>${tr("Wear headphones so the “Me” track does not pick up the speakers.")}</li>
      <li>${tr("Turn off music and notification sounds: everything your computer plays is recorded.")}</li>
      <li>${tr("Let everyone in the meeting know you are recording.")}</li>
      <li>${tr("Closing the window keeps recording; the menu bar shows the status. The summary and action items come after you stop.")}</li>
    </ul>
  </div></div>${liveAside()}</div>`;
}

/** Same live meeting already on screen: update around the notes editor instead of rebuilding it. */
export function patchLive(d: MeetingDetail): boolean {
  if (statusOf(d) !== "recording" || !$(`.split[data-live="${CSS.escape(d.id)}"]`)) return false;
  const top = $("#liveTop");
  const aside = $(".split[data-live] > aside.tx");
  if (!top || !aside) return false;
  // Typing the title or choosing a folder: leave that part alone until the next change.
  const editing = ["title", "liveFolder"].includes(document.activeElement?.id ?? "");
  if (!editing) setHtml(top, liveTop(d));
  replaceHtml(aside, liveAside());
  return true;
}

function liveTop(d: MeetingDetail): Html {
  const r = S.st!.recording!;
  const date = html`<div class="meta"><span>${`${dayLabel(d.createdAt)} · ${hhmm(d.createdAt)}`}</span><span class="dot" aria-hidden="true">·</span><button class="meta-pick" data-action="templateMenu" title="${tr("Summary template")}" aria-haspopup="menu">${tr("Template: {name}", { name: templateName(templateOf(d)) })}${ICON.caret}</button>${d.localOnly ? html`<span class="dot" aria-hidden="true">·</span>${syncMark(d, true)}` : ""}</div>`;
  return html`${titleInput(d)}${date}${templateSuggestBar(d)}${r.warnings.map((w) => banner(WARN_TEXT[w]))}${liveBanner(r.live)}${setupCard(d)}${contextCard(r)}${termsCard(r.termHints ?? [], r.termsAdded ?? [])}`;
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
  return html`<section class="setup done lterms" aria-label="${tr("Terms heard")}">
    <div class="setup-head">${tr("Terms heard")}<span class="setup-sub">${tr("In the hint sentence for the rest of this meeting")}</span></div>
    ${added.length ? html`<div class="lt-chips">${added.map(chip)}</div>` : EMPTY}
    ${hints.slice(0, 3).map(row)}
  </section>`;
}

/**
 * What the meeting is about, guessed from the transcript so far (app/live-context.ts): nothing to type. Until then, a
 * line saying when; then the guesses, best first, the one in use marked. The best is used without a click, and guessed
 * again a few times until the user picks (the one in use too: it then stays). Picking another (or none) changes the
 * hint sentence from the next part of the transcript.
 */
function contextCard(r: NonNullable<AppState["recording"]>): Html {
  const c = r.context;
  if (!c || c.reason === "no-prompt" || c.reason === "disabled") return EMPTY;
  const opts = r.aboutOptions ?? [];
  const head = (sub: string) => html`<div class="setup-head">${tr("Meeting context")}<span class="setup-sub">${sub}</span></div>`;
  const preview = r.prompt ? html`<div class="about-prompt">${tr("Sent to the recognizer:")} <q>${r.prompt}</q></div>` : EMPTY;
  if (!opts.length) {
    const sub =
      c.state === "guessing"
        ? tr("Guessing what the meeting is about…")
        : c.reason === "no-api"
          ? tr("Guessing it needs an Anthropic or OpenAI key (Settings → Preferences)")
          : c.reason === "gave-up"
            ? tr("Not clear enough to guess: the hint sentence uses the terms heard")
            : c.tries
              ? tr("Not clear yet: guessing again as the meeting goes on")
              : tr("Guessed from the first minutes of the meeting (about 4)");
    return html`<section class="setup done ctx" aria-label="${tr("Meeting context")}">${head(sub)}${preview}</section>`;
  }
  const chosen = opts.findIndex((o) => o.about === r.about);
  const opt = (o: { about: string; score: number }, i: number) =>
    html`<button class="ctx-opt${i === chosen ? " on" : ""}" data-action="aboutPick" data-index="${i}" aria-pressed="${i === chosen}">
      <span class="ctx-text">${o.about}</span><span class="ctx-score" title="${tr("How sure the AI is")}">${Math.round(o.score * 100)}%</span></button>`;
  const sub = r.aboutAuto
    ? c.state === "waiting" || c.state === "guessing"
      ? tr("The best one is in use, guessed again later. Pick one to keep it.")
      : tr("The most likely one is in use. Pick another if it is wrong.")
    : chosen >= 0
      ? tr("Your pick is in use.")
      : tr("None in use: the hint sentence uses the terms heard.");
  return html`<section class="setup done ctx" aria-label="${tr("Meeting context")}">${head(sub)}
    <div class="ctx-opts" role="group">${opts.map(opt)}
      <button class="ctx-opt ctx-none${chosen < 0 ? " on" : ""}" data-action="aboutPick" data-index="-1" aria-pressed="${chosen < 0}">${tr("None of these")}</button>
    </div>${preview}</section>`;
}

/** A guessed context picked (or none: -1). */
export async function pickAbout(index: number): Promise<void> {
  const id = S.st?.recording?.id;
  if (!id) return;
  const r = await B.chooseAbout(id, index);
  if (!r.ok) toast(tr("That suggestion is gone."), 3000);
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

/** Folder of the meeting being recorded, inline (no menu). Nothing when there are no folders. */
function setupCard(d: MeetingDetail): Html {
  const opts = [
    html`<option value="">${tr("Unfiled")}</option>`,
    ...folders().map((f) => html`<option value="${f.id}"${f.id === (folderOf(d)?.id ?? "") ? " selected" : ""}>${f.name}</option>`),
  ];
  const folderRow = folders().length
    ? html`<div class="setup-row"><label class="setup-label" for="liveFolder">${tr("Folder")}</label><select id="liveFolder" class="select">${opts}</select></div>`
    : EMPTY;
  return folderRow === EMPTY ? EMPTY : html`<section class="setup done" aria-label="${tr("Meeting setup")}">${folderRow}</section>`;
}

/** Move the live meeting to another folder. */
export async function setLiveFolder(d: MeetingDetail, to: string | null): Promise<void> {
  const r = await B.setFolder(d.id, to);
  if (!r.ok) {
    toast(r.error ?? tr("Could not move."), 4000);
    return renderMain(true);
  }
  d.folder = to;
  renderMain();
}

const lagText = (l: LiveStatus) =>
  l.latencyMs !== undefined ? ` · ${tr("~{n} seconds behind", { n: Math.max(1, Math.round(l.latencyMs / 1000)) })}` : "";

function liveAside(): Html {
  const r = S.st!.recording!;
  const t = clock((Date.now() - r.startedAt) / 1000);
  const card = html`<div class="rec-card${r.paused ? " paused" : ""}">
      <div class="wave" id="wave" aria-hidden="true">${Array.from({ length: WAVE }, () => html`<i></i>`)}</div>
      <div class="rec-ctl">
        <button class="round" data-action="pause" aria-label="${r.paused ? tr("Keep recording") : tr("Pause recording")}" title="${r.paused ? tr("Resume") : tr("Pause")}">${
          r.paused ? ICON.play : ICON.pause
        }</button>
        <button class="round stop" data-action="stop" ${S.st?.busy ? "disabled" : ""} aria-label="${tr("Stop recording and create notes")}" title="${tr("Stop and create notes")}">${ICON.stop}</button>
        <div class="rec-time"><b id="timer">${r.paused ? tr("{time} — paused", { time: t }) : t}</b>
          <small><span class="lv" id="lvMe"><i></i>${tr("Me (mic)")}</span><span class="lv" id="lvThem"><i></i>${tr("Them (computer)")}</span></small></div>
        <span class="rec-state">${S.st?.busy === "stopping" ? tr("Stopping…") : r.paused ? tr("Paused") : tr("Listening")}</span>
      </div>
    </div>`;
  const l = r.live;
  const foot =
    l.mode === "realtime"
      ? html`<span class="gdot"></span><span>${tr("Live")}${lagText(l)} · ${tr("transcribing {where}", { where: asrWhere(l.asr) })}</span>`
      : l.mode === "near-live"
        ? html`<span class="gdot"></span><span>Near-live${lagText(l)} · ${tr("transcribing {where}", { where: asrWhere(l.asr) })}</span>`
        : l.mode === "degraded"
          ? html`<span class="gdot warn"></span><span>${tr("Live transcript paused · still recording")}</span>`
          : l.reason === "models"
            ? html`<span class="gdot off"></span><span>${tr("Transcript comes once the models are downloaded")}</span>`
            : html`<span class="gdot off"></span><span>${tr("Transcript comes after recording stops")}</span>`;
  const body =
    l.mode === "off"
      ? html`<div class="tx-empty">${
          l.reason === "models"
            ? tr(
                "Recording normally. The speech recognition model is not downloaded yet (the download waits while you record, to keep your call smooth): the transcript and summary are made after you stop, once it is downloaded.",
              )
            : tr("The transcript and summary come after recording stops.")
        }</div>`
      : html`<div id="txList" class="${listClass(r)}">${liveRows()}</div>`;
  return html`<aside class="tx">${txHead(tr("Live transcript"))}${card}
    <div class="tx-body" id="txBody">${body}</div><div class="tx-foot">${foot}</div></aside>`;
}

/**
 * Caret blinking after the newest text of the live transcript (CSS ::after on the last
 * paragraph, or on the empty-state line): the app is listening and recognizing. Only while
 * recording with live transcription on (not paused, not degraded). Accent and quicker while a
 * track has speech (levels), dim and slower in silence. Visual only (no sound, quy tắc #2).
 */
function listClass(r: NonNullable<AppState["recording"]>): string {
  if (r.paused || (r.live.mode !== "near-live" && r.live.mode !== "realtime")) return "";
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

export function drawWave(): void {
  const w = $("#wave");
  if (!w) return;
  const bars = w.children;
  const paused = !!S.st?.recording?.paused;
  for (let i = 0; i < bars.length; i++) {
    const v = paused ? 0 : (levels[i] ?? 0);
    // Levels are dB mapped to 0..1 (−60 dB → 0, see domain/recorder/level.ts levelOf): room noise sits
    // below ~0.3, speech around 0.5–0.8. Stretch that range over the bar height.
    (bars[i] as HTMLElement).style.transform = `scaleY(${Math.max(0.08, Math.min(1, (v - 0.3) / 0.5)).toFixed(3)})`;
  }
}
