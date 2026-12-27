/**
 * "My notes" as lines (docs/design/notes.md "My notes, line by line"): one field, each Enter a line, with a grip before the
 * line under the mouse: drag it (line-drag.ts), or click for its menu. Saving is in meeting.ts; bold, italic and the clipboard in rich.ts.
 *
 * Typing is left to the browser. Everything else (paste, move, delete, undo) makes the new text and draws the lines again, so
 * undo is ours too: the browser's knows nothing of lines drawn by code.
 */
import { $, S } from "./state.js";
import { html, setHtml } from "./html.js";
import { toast, tr } from "./ui.js";
import { closeMenu, showMenu } from "./actions.js";
import { bulletOf, indentLines } from "./bullets.js";
import { sendEdit } from "./line-edit.js";
import { type Place, plain, replaced, tidy, toRuns } from "./marks.js";
import { notesTyped } from "./meeting.js";
import { flat, richLines, richText, select, selected } from "./rich.js";
import { renderMain } from "./shell.js";

const UNDO_MS = 8000;
/** What is typed within this time is undone together: some Vietnamese input methods take letters away and type them again. */
const TYPING_MS = 2000;
const UNDO_STEPS = 200;

const field = () => $("#myNotes");
const START: Place = { line: 0, col: 0 };

/** Show a text. `at`: the cursor, when it is in the field. */
export function setNotes(el: HTMLElement, text: string, at?: Place): void {
  setHtml(el, richLines(text));
  el.classList.toggle("empty", !text);
  hideGrip();
  if (at && document.activeElement === el) select(el, at);
}

/** The field shows this text (marks may be written another way). */
export const showsNotes = (el: HTMLElement, text: string) => richText(el) === tidy(text);

/** The steps of the text shown. Changed from outside (another computer, another meeting): they start again. */
function steps(el: HTMLElement): NonNullable<typeof S.notesUndo> {
  const n = S.notes!;
  const u = S.notesUndo;
  if (u?.id === n.id && u.shown === n.text) return u;
  S.notesUndo = { id: n.id, list: [{ text: tidy(n.text), at: selected(el)?.to ?? START }], at: 0, shown: n.text, typing: 0 };
  return S.notesUndo;
}

function step(u: NonNullable<typeof S.notesUndo>, text: string, at: Place, typed = false): void {
  const now = Date.now();
  if (u.list[u.at]!.text === text) return;
  u.list.length = u.at + 1;
  if (typed && u.typing && now - u.typing < TYPING_MS) u.list[u.at] = { text, at };
  else u.list.push({ text, at });
  if (u.list.length > UNDO_STEPS) u.list.shift();
  u.at = u.list.length - 1;
  // Counted from its first letter: typing without a pause is several steps.
  if (!typed || now - u.typing >= TYPING_MS) u.typing = typed ? now : 0;
}

/** To be saved; the steps go on from it. */
function save(text: string): void {
  notesTyped(text);
  if (S.notesUndo) S.notesUndo.shown = text;
}

const lineAt = (el: HTMLElement, n: number) => el.children[n] as HTMLElement | undefined;

/** A change made by code: draw it, remember it, save it. */
function change(el: HTMLElement, text: string, at: Place): void {
  step(steps(el), text, at);
  setNotes(el, text, at);
  save(text);
}

function typed(el: HTMLElement, type: string): void {
  if (!S.notes) return;
  const text = richText(el);
  el.classList.toggle("empty", !text);
  hideGrip();
  hideUndo();
  if (!S.composing) {
    const at = selected(el)?.to ?? START;
    const u = steps(el);
    const letter = type === "deleteContentBackward" && u.shown.length - text.length <= 2;
    step(u, text, at, letter || type === "insertText" || type === "insertCompositionText");
    // The browser took the line elements away (everything deleted): put them back.
    if (!flat(el)) setNotes(el, text, at);
    // "- " typed: a bullet from now on.
    else if (bulletOf(text.split("\n")[at.line] ?? "") && !lineAt(el, at.line)?.dataset.bullet) setNotes(el, text, at);
    // A new line starts plain, also after a bold one.
    else if (type === "insertParagraph") {
      const line = el.children[at.line];
      if (line && !line.textContent) {
        setHtml(line, html`<br>`);
        select(el, at);
      }
    }
  }
  save(text);
}

function undo(el: HTMLElement, by: 1 | -1): void {
  const u = steps(el);
  const to = u.list[u.at + by];
  if (!to) return;
  u.at += by;
  u.typing = 0;
  setNotes(el, to.text, to.at);
  save(to.text);
  hideUndo();
}

export function notesPaste(el: HTMLElement, text: string): void {
  const at = selected(el);
  if (!at) return;
  const all = richText(el);
  // A bullet pasted at the start of a bullet takes its place, not "- - ".
  const own = bulletOf(all.split("\n")[at.from.line] ?? "").length;
  const from = own && at.from.col <= own && bulletOf(text) ? { ...at.from, col: 0 } : at.from;
  const r = replaced(all, from, at.to, text);
  change(el, r.text, r.at);
  window.getSelection()?.focusNode?.parentElement?.scrollIntoView({ block: "nearest" });
}

// ───────────────────────── bullets ─────────────────────────

/** Tab and Shift+Tab on the lines selected. */
function indent(el: HTMLElement, by: 1 | -1): boolean {
  const at = selected(el);
  if (!at || !S.notes) return false;
  const was = richText(el).split("\n");
  // Selected up to the start of a line: that line is not meant.
  const last = at.to.line > at.from.line && at.to.col <= bulletOf(was[at.to.line]!).length ? at.to.line - 1 : at.to.line;
  const now = indentLines(was, at.from.line, last, by);
  if (!now) return false;
  /** The same place among the words. */
  const moved = ({ line, col }: Place): Place => ({
    line,
    col: Math.max(0, col - bulletOf(was[line]!).length) + bulletOf(now[line]!).length,
  });
  change(el, now.join("\n"), moved(at.to));
  select(el, moved(at.from), moved(at.to));
  return true;
}

/** Enter and Backspace where the browser does not know what a bullet is. True = done here. */
function bulletKey(el: HTMLElement, type: string): boolean {
  const sel = window.getSelection();
  const at = sel?.isCollapsed ? caretBullet(el, sel) : null;
  if (at && /^insert(?:Paragraph|LineBreak)$/.test(type)) return at.empty && indent(el, -1);
  if (at?.start && /^delete(?:Content|Word|SoftLine|HardLine)Backward$/.test(type)) {
    const lines = richText(el).split("\n");
    lines[at.line] = lines[at.line]!.slice(bulletOf(lines[at.line]!).length);
    change(el, lines.join("\n"), { line: at.line, col: 0 });
    return true;
  }
  // Everything deleted: no bullet is left behind.
  if (sel && !sel.isCollapsed && type.startsWith("delete") && el.querySelector("[data-bullet]")) {
    const [all, s] = [richText(el).split("\n"), selected(el)];
    const end = all.length - 1;
    if (!s || s.from.line || s.from.col > bulletOf(all[0]!).length || s.to.line < end || s.to.col < plain(toRuns(all[end]!)).length)
      return false;
    change(el, "", START);
    return true;
  }
  return false;
}

/** The bullet the cursor is in: whether it is before its first word, and whether there are any. */
function caretBullet(el: HTMLElement, sel: Selection): { line: number; start: boolean; empty: boolean } | null {
  const n = sel.focusNode;
  const line = (n instanceof Element ? n : n?.parentElement)?.closest<HTMLElement>("#myNotes > [data-bullet]");
  if (!line || !n) return null;
  const before = document.createRange();
  before.setStart(line, 0);
  before.setEnd(n, sel.focusOffset);
  return { line: [...el.children].indexOf(line), start: !before.toString(), empty: !line.textContent?.trim() };
}

// ───────────────────────── one line ─────────────────────────

function hideGrip(): void {
  const g = $("#notesGrip");
  if (g) g.hidden = true;
}

/** "Undo" on the page is for the last thing done, not for what was typed after it. */
function hideUndo(): void {
  if ($('#toast [data-action="undoNotes"]')) $("#toast")!.hidden = true;
}

/** The grip goes to the line under the mouse; an empty line has none. */
function showGrip(e: PointerEvent): void {
  const el = field();
  const g = $("#notesGrip");
  if (!el || !g || S.lineDrag || S.pressing) return;
  const wrap = (e.target as HTMLElement).closest?.(".notes-wrap");
  if (!wrap) hideGrip();
  if (!wrap || (e.target as HTMLElement).closest("#notesGrip")) return;
  const box = el.getBoundingClientRect();
  const line = document.elementFromPoint(box.left + box.width / 2, e.clientY)?.closest<HTMLElement>("#myNotes > div");
  g.hidden = !line?.textContent?.trim();
  if (!line || g.hidden) return;
  g.dataset.line = String([...el.children].indexOf(line));
  g.style.top = `${line.offsetTop}px`;
}

const offerUndo = (said: string) => toast(said, UNDO_MS, { action: "undoNotes", label: tr("Undo") });

/** Line `from` next to line `to` (line-drag.ts). `was`: the lines when the drag began; changed since = nothing moves. */
export function moveNote(was: string[], from: number, to: { line: number; side: "before" | "after" }): void {
  const el = field();
  if (!el || !S.notes || richText(el) !== was.join("\n")) return;
  const lines = [...was];
  const [line] = lines.splice(from, 1);
  let at = to.side === "before" ? to.line : to.line + 1;
  if (at > from) at--;
  if (at === from) return;
  lines.splice(at, 0, line!);
  change(el, lines.join("\n"), { line: at, col: plain(toRuns(line!)).length });
  offerUndo(tr("Line moved"));
}

/** The words of a line for the list of action items: not its "- " or "[ ]". */
const asItem = (line: string) =>
  line
    .replace(/^\s*(?:[-*•+]|\d+[.)])\s+/, "")
    .replace(/^(?:\[[ xX]?\]\s*)+/, "")
    .trim();

export async function noteAction(action: string, target: HTMLElement): Promise<void> {
  const el = field();
  const d = S.detail;
  if (!el || !d) return;
  const n = Number(target.dataset.line);
  const lines = richText(el).split("\n");
  switch (action) {
    case "undoNotes":
      return undo(el, -1);
    case "noteMenu": {
      const menu = $("#menu")!;
      if (!menu.hidden && menu.dataset.for === `note:${n}`) return closeMenu();
      menu.dataset.for = `note:${n}`;
      const todo =
        d.canEdit && d.summary ? html`<button data-action="noteTodo" data-line="${n}">${tr("Add to the action items")}</button><hr>` : "";
      return showMenu(target, [todo, html`<button class="danger" data-action="noteDelete" data-line="${n}">${tr("Delete")}</button>`], {
        left: true,
      });
    }
    case "noteDelete": {
      closeMenu();
      lines.splice(n, 1);
      const line = Math.min(n, Math.max(0, lines.length - 1));
      change(el, lines.join("\n"), { line, col: 0 });
      return offerUndo(tr("Line deleted"));
    }
    case "noteTodo": {
      closeMenu();
      const text = asItem(lines[n] ?? "");
      // The line stays in the notes: they are what a new summary is made from.
      if (text && (await sendEdit(d.id, { op: "todo", text }, tr("Added to the action items")))) renderMain();
    }
  }
}

export function installNotesEdit(): void {
  document.addEventListener("beforeinput", (e) => {
    const el = field();
    if (!el || e.target !== el || !S.notes) return;
    if (e.inputType === "historyUndo" || e.inputType === "historyRedo") {
      e.preventDefault();
      undo(el, e.inputType === "historyUndo" ? -1 : 1);
    } else if (!S.composing && bulletKey(el, e.inputType)) {
      e.preventDefault();
    } else if (e.inputType === "insertLineBreak") {
      e.preventDefault();
      document.execCommand("insertParagraph");
    } else if (!S.composing) steps(el); // the text before the first change
  });
  document.addEventListener("input", (e) => {
    const el = e.target as HTMLElement;
    if (el.id === "myNotes") typed(el, (e as InputEvent).inputType);
  });
  // The word is whole only now.
  document.addEventListener("compositionend", (e) => {
    const el = e.target as HTMLElement;
    if (el.id === "myNotes") typed(el, "insertCompositionText");
  });
  document.addEventListener("keydown", (e) => {
    const el = e.target as HTMLElement;
    if (el.id !== "myNotes" || e.altKey) return;
    if (e.key === "Tab" && !e.metaKey && !e.ctrlKey) {
      e.preventDefault();
      if (!e.isComposing && !S.composing) indent(el, e.shiftKey ? -1 : 1);
      return;
    }
    // Tab does not leave the notes: Escape does. A drag has its own Escape (line-drag.ts).
    if (e.key === "Escape" && !e.isComposing && !S.composing) el.blur();
    if (e.isComposing || !(e.metaKey || e.ctrlKey)) return;
    const key = e.key.toLowerCase();
    if (key !== "z" && !(key === "y" && e.ctrlKey)) return;
    e.preventDefault();
    undo(el, key === "y" || e.shiftKey ? 1 : -1);
  });
  document.addEventListener("pointermove", showGrip);
  // The cursor stays in the notes while a line is dragged or its menu is open.
  document.addEventListener("mousedown", (e) => {
    if ((e.target as HTMLElement).closest?.("#notesGrip")) e.preventDefault();
  });
}
