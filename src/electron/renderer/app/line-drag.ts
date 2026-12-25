/**
 * Dragging a line of the summary, or of "My notes", by its grip (docs/design/notes.md "Dragging a line"). A press that does not move is the
 * grip's click (its menu, line-edit.ts). While dragging only classes change on the page; main moves the line when it is
 * dropped (domain/output/summary-edit.ts) and the page is drawn again.
 */
import { $, S } from "./state.js";
import { closeMenu } from "./actions.js";
import { lineOf, sendEdit, settleLine } from "./line-edit.js";
import { moveNote } from "./notes-edit.js";
import { richText } from "./rich.js";
import { renderMain } from "./shell.js";

/** Pixels the mouse moves before a press is a drag. */
const START_PX = 4;
/** Near the top or bottom of the page it scrolls. */
const EDGE_PX = 48;

type Drag = NonNullable<typeof S.lineDrag>;

/** The lines on the page, with their numbers. */
const rows = (d: Drag): [HTMLElement, number][] =>
  d.what === "notes"
    ? [...document.querySelectorAll<HTMLElement>("#myNotes > div")].map((el, n) => [el, n])
    : [...document.querySelectorAll<HTMLElement>(".md li[data-line]")].map((el) => [el, Number(el.dataset.line)]);
const depth = (l: string | undefined) => (l && /^\s*[-*•]\s/.test(l) ? /^\s*/.exec(l)![0].length : -1);

/** Line `n` and those indented under it: [n, end). They move together. */
function blockEnd({ what, lines, line }: Drag): number {
  let to = line + 1;
  while (what === "summary" && depth(lines[to]) > depth(lines[line])) to++;
  return to;
}

/** The page scrolls in the box around the lines. */
function scroller(d: Drag): HTMLElement | null {
  let el = $(d.what === "notes" ? "#notesBox" : ".md");
  while (el && !(el.scrollHeight > el.clientHeight && /auto|scroll/.test(getComputedStyle(el).overflowY))) el = el.parentElement;
  return el;
}

function clear(): void {
  for (const el of document.querySelectorAll(".moving, .drop-before, .drop-after"))
    el.classList.remove("moving", "drop-before", "drop-after");
}

/** Where the line would go: the row nearest to the mouse, before or after it. Null = outside the lines. */
function pick(d: Drag): Drag["to"] {
  const box = $(d.what === "notes" ? "#notesBox" : ".doc")?.getBoundingClientRect();
  if (!box || d.x < box.left || d.x > box.right) return null;
  const end = blockEnd(d);
  let best: { r: DOMRect; n: number; far: number } | null = null;
  for (const [el, n] of rows(d)) {
    if (n >= d.line && n < end) continue;
    const r = el.getBoundingClientRect();
    const far = d.y < r.top ? r.top - d.y : d.y > r.bottom ? d.y - r.bottom : 0;
    if (!best || far < best.far) best = { r, n, far };
  }
  if (!best) return null;
  const { r, n } = best;
  if (d.y < r.top + r.height / 2) return { line: n, side: "before" };
  // Below a line that has others under it: first of those, where the mark is drawn.
  const next = n + 1;
  if (d.what === "summary" && depth(d.lines[next]) > depth(d.lines[n]) && (next < d.line || next >= end))
    return { line: next, side: "before" };
  return { line: n, side: "after" };
}

/** Marks on the page. Looked up each time: it may have been drawn again. */
function mark(d: Drag): void {
  clear();
  d.to = pick(d);
  const end = blockEnd(d);
  for (const [el, n] of rows(d)) {
    if (n >= d.line && n < end) el.classList.add("moving");
    if (n === d.to?.line) el.classList.add(`drop-${d.to.side}`);
  }
}

function start(d: Drag): void {
  d.on = true;
  closeMenu();
  document.body.classList.add("dragging-line");
  const step = () => {
    if (S.lineDrag !== d || !d.on) return;
    const el = scroller(d);
    const r = el?.getBoundingClientRect();
    if (el && r) {
      const by = d.y < r.top + EDGE_PX ? d.y - r.top - EDGE_PX : d.y > r.bottom - EDGE_PX ? d.y - r.bottom + EDGE_PX : 0;
      const was = el.scrollTop;
      if (by) el.scrollTop += Math.max(-14, Math.min(14, by / 3));
      if (el.scrollTop !== was) mark(d);
    }
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

/** No drag any more. The release that follows is still not a click (`over`). */
function stop(d: Drag): void {
  d.on = false;
  d.over = true;
  document.body.classList.remove("dragging-line");
  clear();
}

async function drop(d: Drag): Promise<void> {
  const to = d.to;
  if (d.what === "notes") {
    if (to && S.detail?.id === d.id) moveNote(d.lines, d.line, to);
    return;
  }
  // A line being typed is saved by the press on the grip; it may be one of these two.
  const typed = S.lineEdit?.kind === "text" ? S.lineEdit.line : -1;
  if (!to || !(await settleLine()) || S.detail?.id !== d.id) return renderMain(true);
  const count = S.detail.summary?.split("\n").length;
  const now = (n: number) => {
    const same = n === typed && count === d.lines.length;
    return { line: n, was: (same ? lineOf(n) : undefined) ?? d.lines[n]! };
  };
  await sendEdit(d.id, { op: "move", ...now(d.line), to: { ...now(to.line), side: to.side } });
  if (S.detail?.id === d.id) renderMain(true);
}

export function installLineDrag(): void {
  document.addEventListener("pointerdown", (e) => {
    const grip = (e.target as HTMLElement).closest<HTMLElement>(".grip");
    const d = S.detail;
    if (!grip || e.button !== 0 || !d) return;
    const notes = grip.id === "notesGrip" ? $("#myNotes") : null;
    if (!notes && !(d.canEdit && d.summary)) return;
    S.lineDrag = {
      what: notes ? "notes" : "summary",
      id: d.id,
      line: Number(grip.dataset.line),
      lines: notes ? richText(notes).split("\n") : d.summary!.split("\n").map((l) => l.replace(/\r$/, "")),
      from: { x: e.clientX, y: e.clientY },
      x: e.clientX,
      y: e.clientY,
      on: false,
      over: false,
      to: null,
    };
  });
  document.addEventListener("pointermove", (e) => {
    const d = S.lineDrag;
    if (!d || d.over) return;
    [d.x, d.y] = [e.clientX, e.clientY];
    if (!d.on && Math.hypot(d.x - d.from.x, d.y - d.from.y) < START_PX) return;
    if (!d.on) start(d);
    mark(d);
  });
  const end = (take: boolean) => () => {
    const d = S.lineDrag;
    if (!d) return;
    const on = d.on;
    if (on) stop(d);
    // The click of this release comes first, and is not one.
    setTimeout(() => {
      if (S.lineDrag === d) S.lineDrag = null;
    }, 0);
    if (on && take) void drop(d);
  };
  document.addEventListener("pointerup", end(true));
  document.addEventListener("pointercancel", end(false));
  window.addEventListener("blur", end(false));
  document.addEventListener(
    "click",
    (e) => {
      if (S.lineDrag?.over) e.stopPropagation();
    },
    true,
  );
  document.addEventListener(
    "keydown",
    (e) => {
      if (e.key !== "Escape" || !S.lineDrag?.on) return;
      e.preventDefault();
      e.stopPropagation();
      stop(S.lineDrag);
    },
    true,
  );
}
