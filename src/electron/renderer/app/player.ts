/** Transcript player: audio of both tracks, the word being spoken. */
import { $, S } from "./state.js";
import { EMPTY, html, replaceHtml, setHtml, type Html } from "./html.js";
import { ICON, clock, toast, tr } from "./ui.js";
import { recordingAway, stopPlaying } from "./meeting.js";
import { patchPeek } from "./peek.js";

// ───────────────────────── recording playback (transcript player) ─────────────────────────
//
// One <audio> per recorded track, outside the DOM so re-renders do not touch them: "Tôi" and "Họ"
// are separate files (me.opus / them.opus) played together, kept in step with the longest one.
// File time = meeting time = transcript time, so the paragraph being heard is found by timestamp.
// Never while recording (quy tắc #2): main refuses the files then, and a recording start closes it.

export type Player = { id: string; els: HTMLAudioElement[]; rate: number; error: string | null; started: boolean; dragging: boolean };

export const RATES = [1, 1.25, 1.5, 2];

/** Same as AUDIO_SCHEME in src/electron/media.ts (renderer scripts cannot import it). */
const AUDIO_URL = "meeting-audio://local";

export function ensurePlayer(d: MeetingDetail): Player | null {
  if (S.player && S.player.id !== d.id) closePlayer();
  if (S.player || !d.audio.length || S.st?.recording) return S.player;
  const p: Player = { id: d.id, els: [], rate: 1, error: null, started: false, dragging: false };
  // Each player its own address: Chromium keeps the length of an address it has seen, and a meeting that was continued is
  // longer than before (seen: 00:42 for 00:47).
  const fresh = `?${Date.now()}`;
  p.els = d.audio.map((track) => {
    const a = new Audio();
    a.preload = "metadata";
    a.src = `${AUDIO_URL}/${encodeURIComponent(d.id)}/${track}${fresh}`;
    a.addEventListener("loadedmetadata", () => S.player === p && patchPlayer());
    a.addEventListener("seeked", () => S.player === p && patchPlayer());
    a.addEventListener("pause", () => S.player === p && patchPlayer());
    a.addEventListener("ended", () => {
      if (S.player !== p || a !== master(p)) return;
      for (const e of p.els) e.pause();
      patchPlayer();
    });
    a.addEventListener("error", () => {
      if (S.player !== p) return;
      p.error = tr("Could not open this meeting's recording.");
      for (const e of p.els) e.pause();
      renderPlayer();
    });
    return a;
  });
  S.player = p;
  return p;
}

export function closePlayer(): void {
  clearWord();
  if (!S.player) return;
  for (const a of S.player.els) {
    a.pause();
    a.removeAttribute("src");
    a.load(); // releases the file
  }
  S.player = null;
  S.heard = new Set();
  cancelAnimationFrame(S.playerRaf);
  S.playerRaf = 0;
}

const finite = (x: number) => (Number.isFinite(x) ? x : 0);

/** The longest track leads; the others follow it. */
export function master(p: Player): HTMLAudioElement {
  return p.els.reduce((a, b) => (finite(b.duration) > finite(a.duration) ? b : a));
}

export const playerDur = (p: Player) => finite(master(p).duration) || (S.detail?.id === p.id ? S.detail.durationSec : 0);

export const playerTime = (p: Player) => master(p).currentTime;

export const isPlayingNow = (p: Player) => p.els.some((a) => !a.paused);

export async function playPlayer(p: Player): Promise<void> {
  if (S.st?.recording) return toast(tr("Cannot play while recording: the sound would end up in the recording."));
  stopPlaying(); // a voice sample of the Người nói tab
  if (playerTime(p) >= playerDur(p) - 0.05) seekPlayer(p, 0);
  p.started = true;
  const t = playerTime(p);
  try {
    await Promise.all(
      p.els.map((a) => {
        a.playbackRate = p.rate;
        if (Math.abs(a.currentTime - t) > 0.05 && t < finite(a.duration)) a.currentTime = t;
        return t < finite(a.duration) || !Number.isFinite(a.duration) ? a.play() : Promise.resolve();
      }),
    );
  } catch (e) {
    if (S.player === p && (e as Error).name !== "AbortError") {
      p.error = tr("Could not play the recording.");
      renderPlayer();
    }
  }
  patchPlayer();
}

export function pausePlayer(): void {
  if (S.player) for (const a of S.player.els) a.pause();
  patchPlayer();
}

export function seekPlayer(p: Player, sec: number): void {
  const t = Math.max(0, Math.min(sec, playerDur(p) || sec));
  p.started = true;
  for (const a of p.els) a.currentTime = Number.isFinite(a.duration) ? Math.min(t, a.duration) : t;
  patchPlayer();
}

/** Keep the following tracks on the leader's clock (they share the output clock; this only fixes start skew). */
function syncTracks(p: Player): void {
  const m = master(p);
  if (m.seeking) return;
  for (const a of p.els) {
    if (a === m || a.paused || a.seeking || m.currentTime >= finite(a.duration)) continue;
    if (Math.abs(a.currentTime - m.currentTime) > 0.15) a.currentTime = m.currentTime;
  }
}

function playerFrame(): void {
  S.playerRaf = 0;
  if (!S.player) return;
  syncTracks(S.player);
  // Played from a peek: to the end of what it shows.
  if (S.peek?.played && !$("#txBody") && playerTime(S.player) >= S.peek.until) pausePlayer();
  patchPlayer();
}

/** The bar at the bottom of the transcript card. */
export function playerBar(d: MeetingDetail): Html {
  const away = recordingAway(d);
  if (away)
    return html`<div class="tx-player off" id="txPlayer"><button class="pl-btn" disabled aria-label="${tr("Play")}">${ICON.play}</button>
      <span class="pl-note">${tr("The recording is on {computer}.", { computer: away })}</span></div>`;
  if (!d.audio.length) return EMPTY;
  if (S.st?.recording) {
    return html`<div class="tx-player off" id="txPlayer"><button class="pl-btn" disabled aria-label="${tr("Play")}">${ICON.play}</button>
      <span class="pl-note">${tr("No playback while recording: the sound would end up in the recording.")}</span></div>`;
  }
  const p = S.player?.id === d.id ? S.player : null;
  if (p?.error) {
    return html`<div class="tx-player off" id="txPlayer"><button class="pl-btn" disabled aria-label="${tr("Play")}">${ICON.play}</button>
      <span class="pl-note">${p.error}</span></div>`;
  }
  const dur = p ? playerDur(p) : d.durationSec;
  const t = p ? playerTime(p) : 0;
  const on = !!p && isPlayingNow(p);
  return html`<div class="tx-player" id="txPlayer">
    <button class="pl-btn" id="plBtn" data-action="playToggle" aria-label="${on ? tr("Pause") : tr("Play")}" title="${on ? tr("Pause") : tr("Play")} ${tr("(Space)")}">${on ? ICON.pause : ICON.play}</button>
    <span class="pl-t" id="plTime">${clock(t)}</span>
    <input type="range" class="pl-seek" id="plSeek" min="0" max="${dur.toFixed(2)}" step="0.1" value="${t.toFixed(2)}" aria-label="${tr("Playback position")}">
    <span class="pl-t" id="plDur">${clock(dur)}</span>
    <button class="pl-rate" data-action="playRate" id="plRate" title="${tr("Playback speed")}">${p?.rate ?? 1}×</button>
  </div>`;
}

function renderPlayer(): void {
  const el = $("#txPlayer");
  if (el && S.detail) replaceHtml(el, playerBar(S.detail));
  else if (S.peek && S.player?.error) toast(S.player.error, 4000);
  patchPlayer();
}

/** In-place update of the bar and the highlighted paragraph; runs every frame while playing. */
export function patchPlayer(): void {
  const p = S.player;
  if (!p || S.detail?.id !== p.id) return;
  const t = playerTime(p);
  const on = isPlayingNow(p);
  const btn = $("#plBtn");
  if (btn && btn.dataset.on !== String(on)) {
    btn.dataset.on = String(on);
    setHtml(btn, on ? ICON.pause : ICON.play);
    btn.setAttribute("aria-label", on ? tr("Pause") : tr("Play"));
    btn.title = `${on ? tr("Pause") : tr("Play")} ${tr("(Space)")}`;
  }
  patchPeek(on);
  const seek = $<HTMLInputElement>("#plSeek");
  const dur = playerDur(p);
  if (seek && !p.dragging) {
    if (seek.max !== dur.toFixed(2)) seek.max = dur.toFixed(2);
    seek.value = t.toFixed(2);
  }
  const tt = $("#plTime");
  if (tt) tt.textContent = clock(p.dragging && seek ? Number(seek.value) : t);
  const dd = $("#plDur");
  if (dd) dd.textContent = clock(dur);
  markHeard(p.started ? t : -1);
  markWord(p.started ? t : -1);
  if (on && !S.playerRaf) S.playerRaf = requestAnimationFrame(playerFrame);
}

// ── the word being spoken ──
// Drawn with the CSS Custom Highlight API (a Range over the paragraph's text nodes), so the
// paragraph's HTML (search marks, doubtful words, compare marks) stays as it is.

export type WordTiming = { toks: { from: number; to: number }[]; at: number[] };

export const timings = new Map<string, WordTiming>();

/**
 * Start time of each word (whitespace token, as src/domain/output/word-times.ts splits). Notes from
 * before word timing was kept: spread over the segment by length, an estimate.
 */
export function timing(s: Seg): WordTiming {
  if (S.timingFor !== S.detail) {
    S.timingFor = S.detail;
    timings.clear();
    S.segById = new Map((S.detail?.segments ?? []).map((x) => [x.id, x]));
  }
  let w = timings.get(s.id);
  if (w) return w;
  const toks = [...s.text.matchAll(/\S+/g)].map((m) => ({ from: m.index, to: m.index + m[0].length }));
  let at = s.wt;
  if (!at || at.length !== toks.length) {
    const total = toks.reduce((a, t) => a + t.to - t.from + 1, 0) || 1;
    let acc = 0;
    at = toks.map((t) => {
      const v = s.start + ((s.end - s.start) * acc) / total;
      acc += t.to - t.from + 1;
      return v;
    });
  }
  w = { toks, at };
  timings.set(s.id, w);
  return w;
}

/** Index of the word spoken at `t` (the last one started), or -1 before the first. */
function wordAt(w: WordTiming, t: number): number {
  let lo = 0;
  let hi = w.at.length - 1;
  let k = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (w.at[mid]! <= t + 0.02) {
      k = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return k < 0 && w.at.length ? 0 : k;
}

/** A DOM Range over characters [from, to) of an element's text. */
function textRange(el: HTMLElement, from: number, to: number): Range | null {
  const r = document.createRange();
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let pos = 0;
  let started = false;
  for (let n = walk.nextNode() as Text | null; n; n = walk.nextNode() as Text | null) {
    const len = n.data.length;
    if (!started && from < pos + len) {
      r.setStart(n, from - pos);
      started = true;
    }
    if (started && to <= pos + len) {
      r.setEnd(n, to - pos);
      return r;
    }
    pos += len;
  }
  return null;
}

/** Where the paragraphs are: the transcript column, or a peek at it while that is closed. */
const paras = () => $("#txBody") ?? $("#peekBody");

function clearWord(): void {
  S.wordKey = "";
  S.wordEls = [];
  try {
    CSS.highlights?.delete("heard-word");
  } catch {
    /* no highlight API */
  }
}

function markWord(t: number): void {
  if (t < 0 || !S.heard.size || !CSS.highlights) {
    clearWord();
    return;
  }
  const body = paras();
  const parts: { el: HTMLElement; tok: { from: number; to: number } }[] = [];
  for (const id of S.heard) {
    const s = S.segById.get(id) ?? S.detail?.segments.find((x) => x.id === id);
    const el = body?.querySelector<HTMLElement>(`.para[data-seg="${CSS.escape(id)}"]`);
    if (!s || !el) continue;
    const w = timing(s);
    const k = wordAt(w, t);
    if (k >= 0) parts.push({ el, tok: w.toks[k]! });
  }
  const k = parts.map((x) => `${x.el.dataset.seg}:${x.tok.from}`).join("|");
  // Same word on the same (still attached) paragraphs: nothing to redraw.
  if (k === S.wordKey && S.wordEls.every((e) => e.isConnected)) return;
  const ranges = parts.map((x) => textRange(x.el, x.tok.from, x.tok.to)).filter((r): r is Range => !!r);
  S.wordKey = k;
  S.wordEls = parts.map((x) => x.el);
  if (ranges.length) CSS.highlights.set("heard-word", new Highlight(...ranges));
  else CSS.highlights.delete("heard-word");
}

/** Time of the word under a click inside a paragraph, or null (click outside the text). */
export function wordTimeAt(el: HTMLElement, x: number, y: number): number | null {
  const s = S.segById.get(el.dataset.seg!) ?? S.detail?.segments.find((q) => q.id === el.dataset.seg);
  const c = document.caretRangeFromPoint?.(x, y);
  if (!s || !c || !el.contains(c.startContainer)) return null;
  // Character offset of the caret in the paragraph's text.
  const pre = document.createRange();
  pre.setStart(el, 0);
  pre.setEnd(c.startContainer, c.startOffset);
  const off = pre.toString().length;
  const w = timing(s);
  let k = -1;
  for (let i = 0; i < w.toks.length; i++) if (w.toks[i]!.from <= off) k = i;
  return k >= 0 ? w.at[k]! : null;
}

/** Paragraphs whose time span holds `t` (both sides may speak at once). */
function segsAt(t: number): Set<string> {
  if (t < 0 || !S.detail) return new Set();
  const { segments } = S.detail;
  const heard = (tail: number) =>
    new Set(segments.filter((s) => t >= s.start - 0.05 && t < Math.max(s.end, s.start + 0.5) + tail).map((s) => s.id));
  // A paragraph stays marked over a short pause after it, not into the next one.
  const now = heard(0);
  return now.size ? now : heard(0.25);
}

export function markHeard(t: number, force = false): void {
  const now = segsAt(t);
  const same = now.size === S.heard.size && [...now].every((x) => S.heard.has(x));
  if (same && !force) return;
  S.heard = now;
  const body = paras();
  if (!body) return;
  for (const el of body.querySelectorAll<HTMLElement>(".para.heard")) if (!now.has(el.dataset.seg!)) el.classList.remove("heard");
  let first: HTMLElement | null = null;
  for (const id of now) {
    const el = body.querySelector<HTMLElement>(`.para[data-seg="${CSS.escape(id)}"]`);
    if (!el) continue;
    el.classList.add("heard");
    if (!first || el.offsetTop < first.offsetTop) first = el;
  }
  // Follow the audio, unless the user is reading elsewhere (scrolled by hand a moment ago).
  if (!first || (!force && Date.now() - S.userScrollAt < 4000)) return;
  const b = body.getBoundingClientRect();
  const r = first.getBoundingClientRect();
  const top = body.scrollTop + (r.top - b.top) - b.height * 0.25;
  if (force) glide(body, top);
  else if (r.top < b.top || r.bottom > b.top + b.height * 0.85) body.scrollTo({ top, behavior: "smooth" });
}

const GLIDE_MS = 140;

/**
 * Scroll to a place someone asked for: quick, and as quick from an hour away as from the next paragraph. The browser's own
 * smooth scroll takes longer the farther it goes. Only the last stretch moves, enough to show the direction.
 */
export function glide(box: HTMLElement, top: number): void {
  cancelAnimationFrame(S.glideRaf);
  const to = Math.max(0, Math.min(top, box.scrollHeight - box.clientHeight));
  const far = box.clientHeight * 0.4;
  const from = Math.max(to - far, Math.min(to + far, box.scrollTop));
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  box.scrollTo({ top: still ? to : from, behavior: "instant" }); // also ends a smooth scroll under way
  if (still) return;
  const t0 = performance.now();
  const step = (now: number) => {
    const x = Math.min(1, Math.max(0, (now - t0) / GLIDE_MS));
    box.scrollTop = from + (to - from) * (1 - (1 - x) ** 3);
    if (x < 1) S.glideRaf = requestAnimationFrame(step);
  };
  S.glideRaf = requestAnimationFrame(step);
}
