/**
 * Typing with bold and italic (docs/design/notes.md "Bold and italic"): a line of the summary (line-edit.ts) and "My notes"
 * (notes-edit.ts). An editor is an element with `data-rich`; with `data-lines` each child is one line. Its text is markdown
 * (marks.ts); the page shows the words with the marks applied.
 *
 * What is typed is the browser's work: nothing here changes the page while a word is typed, or a Vietnamese input method
 * loses its place.
 */
import { $, S, cmdKey } from "./state.js";
import { type Html, html, typeHtml } from "./html.js";
import { bulletOf, depthOf } from "./bullets.js";
import { between, fromRuns, type Place, plain, type Run, toRuns } from "./marks.js";
import { formatLine } from "./line-edit.js";
import { notesPaste } from "./notes-edit.js";
import { renderMain } from "./shell.js";

export type Mark = "b" | "i";

/** Marks and all, for a copy pasted here again. Other programs get the words, and bold and italic as HTML. */
const CLIP = "application/x-notes-markdown";

/** One line, ready to edit. */
export const richHtml = (line: string): Html =>
  html`${toRuns(line).map((r) => {
    const words = r.i ? html`<i>${r.s}</i>` : r.s;
    return r.b ? html`<b>${words}</b>` : words;
  })}`;

/**
 * Several lines, one element each. A bullet's "- " is not among its words but in `data-bullet`, as it is written: the browser
 * copies that to the next line on Enter, and the cursor cannot get into it.
 */
export const richLines = (text: string): Html =>
  html`${text.split(/\r?\n/).map((l) => {
    const mark = bulletOf(l);
    const words = l.slice(mark.length);
    const inner = words ? richHtml(words) : html`<br>`;
    return mark ? html`<div class="bullet d${depthOf(l)}" data-bullet="${mark}">${inner}</div>` : html`<div>${inner}</div>`;
  })}`;

const BLOCK = /^(?:DIV|P|LI|UL|OL|H\d|BLOCKQUOTE|PRE)$/;

/** The lines on the page. The browser nests and splits elements as it likes; only words, marks and line ends count. */
function read(root: Node): Run[][] {
  const lines: Run[][] = [[]];
  let used = false; // the last line has something, or is a line of its own
  let ended = false; // what follows is on another line
  const next = () => {
    lines.push([]);
    used = ended = false;
  };
  /** A <br> at the end of a line only keeps it open. */
  const holds = (br: Node) => {
    let n: Node | null = br;
    while (n && n !== root && !n.nextSibling && !BLOCK.test(n.parentNode?.nodeName ?? "")) n = n.parentNode;
    return !n || n === root || !n.nextSibling || BLOCK.test(n.nextSibling.nodeName);
  };
  const walk = (node: Node, b: boolean, i: boolean) => {
    for (const x of node.childNodes) {
      if (x.nodeType === Node.TEXT_NODE) {
        if (!x.nodeValue) continue;
        if (ended) next();
        const parts = x.nodeValue.replace(/\u00a0/g, " ").split("\n");
        for (const [k, s] of parts.entries()) {
          if (k) next();
          if (s) lines[lines.length - 1]!.push({ s, b, i });
        }
        used = true;
      } else if (x.nodeName === "BR") {
        if (ended) next();
        if (!holds(x)) next();
        used = true;
      } else if (x instanceof HTMLElement) {
        const block = BLOCK.test(x.nodeName);
        if (block && (used || ended)) next();
        if (block && x.dataset.bullet) {
          lines[lines.length - 1]!.push({ s: x.dataset.bullet, b: false, i: false });
          used = true;
        }
        const { fontWeight: w, fontStyle: s } = x.style;
        walk(
          x,
          w ? w === "bold" || Number(w) >= 600 : b || x.nodeName === "B" || x.nodeName === "STRONG",
          s ? s === "italic" : i || x.nodeName === "I" || x.nodeName === "EM",
        );
        if (block) used = ended = true;
      }
    }
  };
  walk(root, false, false);
  return lines;
}

/** What an editor holds, as markdown. */
export const richText = (el: Node): string => read(el).map(fromRuns).join("\n");

/** Each line is an element of its own, as `richLines` makes them. */
export const flat = (el: Element): boolean =>
  el.childNodes.length > 0 && [...el.childNodes].every((x) => x.nodeName === "DIV" && ![...x.childNodes].some((y) => y.nodeName === "DIV"));

export function placeOf(el: Element, node: Node, offset: number): Place {
  const r = document.createRange();
  r.setStart(el, 0);
  r.setEnd(node, offset);
  const lines = read(r.cloneContents());
  return { line: lines.length - 1, col: plain(lines[lines.length - 1]!).length };
}

/** What is selected in an editor (`from` = `to`: only a cursor); null = it is elsewhere. */
export function selected(el: Element): { from: Place; to: Place } | null {
  const sel = window.getSelection();
  if (!sel?.rangeCount) return null;
  const r = sel.getRangeAt(0);
  if (!el.contains(r.startContainer) || !el.contains(r.endContainer)) return null;
  const from = placeOf(el, r.startContainer, r.startOffset);
  return { from, to: r.collapsed ? from : placeOf(el, r.endContainer, r.endOffset) };
}

function nodeAt(el: Element, p: Place): [Node, number] {
  const line = el.hasAttribute("data-lines") ? (el.children[p.line] ?? el.lastElementChild ?? el) : el;
  const texts = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
  let left = Math.max(0, p.col - (line instanceof HTMLElement ? (line.dataset.bullet?.length ?? 0) : 0));
  let last: Node | null = null;
  for (let n = texts.nextNode(); n; n = texts.nextNode()) {
    last = n;
    const size = n.nodeValue!.length;
    if (left <= size) return [n, left];
    left -= size;
  }
  return last ? [last, last.nodeValue!.length] : [line, 0];
}

/** Put the cursor, or a selection, into an editor. */
export function select(el: Element, from: Place, to: Place = from): void {
  window.getSelection()?.setBaseAndExtent(...nodeAt(el, from), ...nodeAt(el, to));
}

const editorOf = (n: Node | null | undefined): HTMLElement | null =>
  (n instanceof Element ? n : n?.parentElement)?.closest<HTMLElement>("[data-rich]") ?? null;

// ───────────────────────── bold and italic on what is selected ─────────────────────────

/** Words selected in a line of the summary that is not being edited. */
function onPage(r: Range): { line: number; from: number; to: number } | null {
  const of = (n: Node) =>
    (n instanceof Element ? n : n.parentElement)?.closest<HTMLElement>(".md.editable .what[data-line]:not([data-rich])") ?? null;
  const el = of(r.startContainer);
  if (!el || !S.detail?.canEdit) return null;
  // Timestamps are not part of the words.
  const count = (node: Node, offset: number) => {
    const x = document.createRange();
    x.setStart(el, 0);
    x.setEnd(node, offset);
    const part = x.cloneContents();
    for (const t of part.querySelectorAll(".ts")) t.remove();
    return part.textContent?.length ?? 0;
  };
  const line = Number(el.dataset.line);
  const from = count(r.startContainer, r.startOffset);
  const end = count(el, el.childNodes.length);
  if (el.contains(r.endContainer)) return { line, from, to: count(r.endContainer, r.endOffset) };
  // Three clicks select up to the start of the next line.
  const row = el.closest("li");
  const next = row?.nextElementSibling;
  const over = next && r.comparePoint(next, 0) >= 0;
  return row &&
    (row.contains(r.endContainer) || over || !next) &&
    from < end &&
    r.toString().trim().length <= row.textContent!.trim().length
    ? { line, from, to: end }
    : null;
}

function target(): { range: Range; editor: HTMLElement | null; page: ReturnType<typeof onPage> } | null {
  const sel = window.getSelection();
  if (!sel?.rangeCount || sel.isCollapsed) return null;
  const range = sel.getRangeAt(0);
  const editor = editorOf(range.startContainer);
  if (editor) return editor.contains(range.endContainer) ? { range, editor, page: null } : null;
  const page = onPage(range);
  return page && page.from < page.to ? { range, editor: null, page } : null;
}

/** On what is selected, or for what is typed next. The browser does it, so that it can undo it. */
export const format = (m: Mark) => document.execCommand(m === "b" ? "bold" : "italic");

/** False = nothing here to format. */
function apply(m: Mark): boolean {
  if (editorOf(document.activeElement)) format(m);
  else {
    const t = target();
    if (!t?.page) return false;
    void formatLine(t.page.line, t.page.from, t.page.to, m);
  }
  return true;
}

/** The two buttons above the selected words. */
function drawBar(): void {
  const bar = $("#fmtBar")!;
  const t = S.pressing || S.composing || S.lineDrag?.on ? null : target();
  bar.hidden = !t;
  if (!t) return;
  for (const b of bar.querySelectorAll<HTMLElement>("[data-fmt]")) {
    const m = b.dataset.fmt as Mark;
    const on = t.editor
      ? document.queryCommandState(m === "b" ? "bold" : "italic")
      : !!t.range.startContainer.parentElement?.closest(m === "b" ? "strong" : "em");
    b.setAttribute("aria-pressed", String(on));
  }
  const r = t.range.getBoundingClientRect();
  const top = r.top - bar.offsetHeight - 7;
  bar.style.top = `${top > 8 ? top : r.bottom + 7}px`;
  bar.style.left = `${Math.max(8, Math.min(window.innerWidth - bar.offsetWidth - 8, r.left + r.width / 2 - bar.offsetWidth / 2))}px`;
}

// ───────────────────────── listeners ─────────────────────────

function put(el: HTMLElement, data: DataTransfer | null): void {
  const own = data?.getData(CLIP);
  const text = own || data?.getData("text/plain") || "";
  if (!text) return;
  if (el.hasAttribute("data-lines")) notesPaste(el, text);
  else typeHtml(richHtml(text.replace(/\s+/g, " ")));
}

export function installRich(): void {
  document.addEventListener("keydown", (e) => {
    const key = e.key.toLowerCase();
    if (!cmdKey(e) || e.altKey || e.shiftKey || e.isComposing || !/^[biu]$/.test(key)) return;
    // Markdown has no underline.
    if (key === "u" ? editorOf(document.activeElement) : apply(key as Mark)) e.preventDefault();
  });
  document.addEventListener("beforeinput", (e) => {
    if (!editorOf(e.target as Node)) return;
    if (e.inputType.startsWith("format") && e.inputType !== "formatBold" && e.inputType !== "formatItalic") e.preventDefault();
  });
  document.addEventListener("paste", (e) => {
    const el = editorOf(e.target as Node);
    if (!el) return;
    e.preventDefault();
    put(el, e.clipboardData);
  });
  const copy = (e: ClipboardEvent) => {
    const el = editorOf(e.target as Node);
    const at = el && selected(el);
    if (!el || !at || !e.clipboardData || window.getSelection()?.isCollapsed) return;
    e.preventDefault();
    const all = richText(el);
    // From the first word of a bullet over more lines: the bullet too.
    const whole = at.to.line > at.from.line && at.from.col === bulletOf(all.split("\n")[at.from.line] ?? "").length;
    const text = between(all, whole ? { ...at.from, col: 0 } : at.from, at.to);
    e.clipboardData.setData(CLIP, text);
    e.clipboardData.setData(
      "text/plain",
      text
        .split("\n")
        .map((l) => plain(toRuns(l)))
        .join("\n"),
    );
    e.clipboardData.setData(
      "text/html",
      html`${text.includes("\n") ? text.split("\n").map((l) => html`<div>${l ? richHtml(l) : html`<br>`}</div>`) : richHtml(text)}`.toString(),
    );
    if (e.type === "cut") document.execCommand("delete");
  };
  document.addEventListener("copy", copy);
  document.addEventListener("cut", copy);
  // Text dragged by the mouse: from outside only its words come in; inside, a line has its grip.
  document.addEventListener("dragstart", (e) => {
    if (editorOf(e.target as Node)) e.preventDefault();
  });
  document.addEventListener("drop", (e) => {
    const el = editorOf(e.target as Node);
    if (!el) return;
    e.preventDefault();
    const r = document.caretRangeFromPoint(e.clientX, e.clientY);
    el.focus();
    if (r && el.contains(r.startContainer))
      window.getSelection()?.setBaseAndExtent(r.startContainer, r.startOffset, r.startContainer, r.startOffset);
    put(el, e.dataTransfer);
  });
  document.addEventListener("compositionstart", (e) => {
    if (editorOf(e.target as Node)) S.composing = true;
  });
  const composed = () => {
    if (!S.composing) return;
    S.composing = false;
    setTimeout(renderMain, 0); // what changed meanwhile
  };
  document.addEventListener("compositionend", composed);
  document.addEventListener("focusout", composed);

  const bar = $("#fmtBar")!;
  // The words stay selected.
  bar.addEventListener("pointerdown", (e) => e.preventDefault());
  bar.addEventListener("mousedown", (e) => e.preventDefault());
  bar.addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("[data-fmt]");
    if (b) apply(b.dataset.fmt as Mark);
    drawBar();
  });
  document.addEventListener("selectionchange", drawBar);
  document.addEventListener("pointerup", () => setTimeout(drawBar, 0));
  document.addEventListener("scroll", drawBar, true);
  window.addEventListener("resize", drawBar);
}
