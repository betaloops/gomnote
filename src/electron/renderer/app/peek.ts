/**
 * The peek: what was said around a timestamp of the summary, beside it, while the transcript column is closed.
 * Hovering shows it, a click keeps it open. With the column open there is none: a click scrolls the column (actions.ts jumpTo).
 */
import { $, S } from "./state.js";
import { html, setHtml } from "./html.js";
import { ICON, toast, tr } from "./ui.js";
import { ensurePlayer, isPlayingNow, pausePlayer, playPlayer, playerTime, seekPlayer } from "./player.js";
import { passageAt } from "./passage.js";
import { hidesTx, txRows } from "./transcript.js";

const OPEN_MS = 300;
/** From one timestamp to the next, with a peek already there. */
const NEXT_MS = 120;
/** Long enough to move the pointer from the timestamp into the peek. */
const CLOSE_MS = 220;
const MAX_HEIGHT = 400;

const stamps = () => [...document.querySelectorAll<HTMLElement>(".doc .ts")];

/** The timestamp the peek belongs to; the page may have been drawn again since. */
function anchorOf(p: NonNullable<typeof S.peek>): HTMLElement | null {
  if (p.anchor.isConnected) return p.anchor;
  const el = stamps()[p.nth];
  if (!el || Number(el.dataset.t) !== p.sec) return null;
  p.anchor = el;
  return el;
}

function show(anchor: HTMLElement, pinned: boolean): void {
  const d = S.detail;
  const el = $("#peek")!;
  cancelTimer();
  if (S.peek?.anchor === anchor) {
    S.peek.pinned ||= pinned;
  } else {
    closePeek();
    const sec = Number(anchor.dataset.t);
    const near = d && hidesTx(d) ? passageAt(d.segments, sec) : null;
    if (!d || !near) return;
    // Now, not at the click on "play": the file's length is known by then.
    const p = ensurePlayer(d);
    const playable = !!p && !p.error;
    S.peek = {
      anchor,
      nth: stamps().indexOf(anchor),
      sec,
      from: near.at.start,
      until: Math.max(...near.segs.map((s) => s.end)),
      pinned,
      played: false,
    };
    setHtml(
      el,
      html`<div class="peek-body" id="peekBody">${txRows(near.segs, d.speakers)}</div>
      <div class="peek-foot">${
        playable
          ? html`<button class="btn" id="peekPlay" data-action="peekPlay">${ICON.play}<span>${tr("Play this part")}</span></button>`
          : ""
      }<span class="grow"></span><button class="btn" data-action="peekOpen">${ICON.transcript}${tr("Open in transcript")}</button></div>`,
    );
    const at = el.querySelector<HTMLElement>(`.para[data-seg="${CSS.escape(near.at.id)}"]`);
    at?.classList.add("at");
    el.hidden = false;
    place(anchor);
    if (at) center(at);
  }
  // The keyboard goes on from here: Tab to the buttons, Space to play, Esc to close.
  if (pinned) el.focus({ preventScroll: true });
}

/** Under the timestamp, or above it near the bottom of the window. */
function place(anchor: HTMLElement): void {
  const el = $("#peek")!;
  const r = anchor.getBoundingClientRect();
  el.style.maxHeight = `${MAX_HEIGHT}px`;
  const below = window.innerHeight - r.bottom - 14;
  const up = el.offsetHeight > below && r.top - 14 > below;
  el.style.top = up ? "auto" : `${r.bottom + 6}px`;
  el.style.bottom = up ? `${window.innerHeight - r.top + 6}px` : "auto";
  el.style.maxHeight = `${Math.min(MAX_HEIGHT, up ? r.top - 14 : below)}px`;
  el.style.left = `${Math.max(8, Math.min(window.innerWidth - el.offsetWidth - 8, r.left - 24))}px`;
}

/** The paragraph at the timestamp in the middle of the peek; its first words when it is longer than that. */
function center(at: HTMLElement): void {
  const body = $("#peekBody")!;
  const b = body.getBoundingClientRect();
  const r = at.getBoundingClientRect();
  body.scrollTop += r.top - b.top - Math.max(8, (b.height - r.height) / 2);
}

export function closePeek(): void {
  cancelTimer();
  if (!S.peek) return;
  const el = $("#peek")!;
  const back = el.contains(document.activeElement) ? anchorOf(S.peek) : null;
  S.peek = null;
  el.hidden = true;
  setHtml(el, "");
  back?.focus({ preventScroll: true });
  if (!$("#txBody")) silence();
}

/** Nothing on the page shows or stops the recording any more: it does not play on, and nothing stays marked as heard. */
export function silence(): void {
  if (!S.player) return;
  S.player.started = false;
  pausePlayer();
}

/** A click on a timestamp: keeps the peek open, or closes the one kept open. */
export function pinPeek(anchor: HTMLElement): void {
  if (S.peek?.pinned && S.peek.anchor === anchor) closePeek();
  else show(anchor, true);
}

/** "Play this part": from the paragraph at the timestamp to the end of what is shown (player.ts stops there). */
export async function playPeek(): Promise<void> {
  const k = S.peek;
  if (!k || !S.detail) return;
  if (S.st?.recording) return toast(tr("Cannot play while recording: the sound would end up in the recording."));
  const p = ensurePlayer(S.detail);
  if (!p || p.error) return;
  if (isPlayingNow(p)) return pausePlayer();
  if (!k.played || playerTime(p) >= k.until) seekPlayer(p, k.from);
  k.played = true;
  await playPlayer(p);
}

function cancelTimer(): void {
  if (S.peekTimer) clearTimeout(S.peekTimer.id);
  S.peekTimer = null;
}

/** One thing waits at a time: a timestamp to open, or null = closing. Asked for again, it goes on waiting. */
function wait(what: HTMLElement | null, ms: number): void {
  if (S.peekTimer?.what === what) return;
  cancelTimer();
  const id = window.setTimeout(() => {
    S.peekTimer = null;
    if (!what) closePeek();
    else if (what.isConnected && what.matches(":hover")) show(what, false);
  }, ms);
  S.peekTimer = { what, id };
}

/** DOM listeners and setup of this module; app.ts calls it once, in order. */
export function installPeek(): void {
  document.addEventListener("mouseover", (e) => {
    if (S.peek?.pinned || S.lineDrag || e.buttons) return cancelTimer();
    const t = e.target as HTMLElement;
    if (t.closest("#peek")) return cancelTimer();
    const ts = t.closest<HTMLElement>(".doc .ts");
    if (ts && S.peek?.anchor === ts) return cancelTimer();
    if (ts && S.detail && hidesTx(S.detail) && $("#menu")!.hidden) return wait(ts, S.peek ? NEXT_MS : OPEN_MS);
    if (S.peek) wait(null, CLOSE_MS);
    else cancelTimer();
  });
  document.documentElement.addEventListener("mouseleave", () => {
    if (S.peek && !S.peek.pinned) wait(null, CLOSE_MS);
    else cancelTimer();
  });
  document.addEventListener("pointerdown", (e) => {
    const t = e.target as HTMLElement;
    if (!S.peek) return cancelTimer();
    if (t.closest("#peek")) {
      S.peek.pinned = true;
      cancelTimer();
    } else if (!t.closest(".doc .ts")) closePeek(); // on a timestamp: its click decides (pinPeek)
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && S.peek) closePeek();
  });
  // It stays by its timestamp, and goes with it out of sight.
  document.addEventListener(
    "scroll",
    (e) => {
      const doc = e.target;
      if (!S.peek || !(doc instanceof HTMLElement) || !doc.classList.contains("doc")) return;
      const a = anchorOf(S.peek);
      const r = a?.getBoundingClientRect();
      const b = doc.getBoundingClientRect();
      if (!a || !r || r.bottom < b.top || r.top > b.bottom) closePeek();
      else place(a);
    },
    { capture: true, passive: true },
  );
  window.addEventListener("resize", () => {
    const a = S.peek && anchorOf(S.peek);
    if (a) place(a);
    else closePeek();
  });
}

/** The peek's button follows the player (player.ts patchPlayer). */
export function patchPeek(on: boolean): void {
  const b = $("#peekPlay");
  if (!b || b.dataset.on === String(on)) return;
  b.dataset.on = String(on);
  setHtml(b, html`${on ? ICON.pause : ICON.play}<span>${on ? tr("Pause") : tr("Play this part")}</span>`);
}
