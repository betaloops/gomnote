/**
 * Dragging a line of the summary by its grip (docs/design/notes.md "Dragging a line"). A press that does not move is the
 * grip's click (its menu, line-edit.ts). While dragging only classes change on the page; main moves the line when it is
 * dropped (domain/output/summary-edit.ts) and the page is drawn again.
 */
import { $, S } from "./state.js";
import { closeMenu } from "./actions.js";
import { lineOf, sendEdit, settleLine } from "./line-edit.js";
import { renderMain } from "./shell.js";

/** Pixels the mouse moves before a press is a drag. */
const START_PX = 4;
/** Near the top or bottom of the page it scrolls. */
const EDGE_PX = 48;

type Drag = NonNullable<typeof S.lineDrag>;

const rows = () => [...document.querySelectorAll<HTMLElement>(".md li[data-line]")];
const depth = (l: string | undefined) => (l && /^\s*[-*•]\s/.test(l) ? /^\s*/.exec(l)![0].length : -1);

/** Line `n` and those indented under it: [n, end). They move together. */
function blockEnd(lines: string[], n: number): number {
  let to = n + 1;
  while (depth(lines[to]) > depth(lines[n])) to++;
  return to;
}

/** The page scrolls in the box around the summary. */
function scroller(): HTMLElement | null {
  let el: HTMLElement | null = $(".md");
  while (el && !(el.scrollHeight > el.clientHeight && /auto|scroll/.test(getComputedStyle(el).overflowY))) el = el.parentElement;
  return el;
}

function clear(): void {
  for (const el of document.querySelectorAll(".md .moving, .md .drop-before, .md .drop-after"))
    el.classList.remove("moving", "drop-before", "drop-after");
}

/** Where the line would go: the row nearest to the mouse, before or after it. Null = outside the summary. */
function pick(d: Drag): Drag["to"] {
  const box = $(".doc")?.getBoundingClientRect();
  if (!box || d.x < box.left || d.x > box.right) return null;
  const end = blockEnd(d.lines, d.line);
  let best: { el: HTMLElement; far: number } | null = null;
  for (const el of rows()) {
    const n = Number(el.dataset.line);
    if (n >= d.line && n < end) continue;
    const r = el.getBoundingClientRect();
    const far = d.y < r.top ? r.top - d.y : d.y > r.bottom ? d.y - r.bottom : 0;
    if (!best || far < best.far) best = { el, far };
  }
  if (!best) return null;
  const n = Number(best.el.dataset.line);
  const r = best.el.getBoundingClientRect();
  if (d.y < r.top + r.height / 2) return { line: n, side: "before" };
  // Below a line that has others under it: first of those, where the mark is drawn.
  const next = n + 1;
  if (depth(d.lines[next]) > depth(d.lines[n]) && (next < d.line || next >= end)) return { line: next, side: "before" };
  return { line: n, side: "after" };
}

/** Marks on the page. Looked up each time: it may have been drawn again. */
function mark(d: Drag): void {
  clear();
  d.to = pick(d);
  const end = blockEnd(d.lines, d.line);
  for (const el of rows()) {
    const n = Number(el.dataset.line);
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
    const el = scroller();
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
    if (!grip || e.button !== 0 || !d?.canEdit || !d.summary) return;
    S.lineDrag = {
      id: d.id,
      line: Number(grip.dataset.line),
      lines: d.summary.split("\n").map((l) => l.replace(/\r$/, "")),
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
