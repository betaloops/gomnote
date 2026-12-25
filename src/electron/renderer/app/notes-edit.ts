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
  const r = replaced(richText(el), at.from, at.to, text);
  change(el, r.text, r.at);
  window.getSelection()?.focusNode?.parentElement?.scrollIntoView({ block: "nearest" });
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
    if (el.id !== "myNotes" || e.isComposing || e.altKey || !(e.metaKey || e.ctrlKey)) return;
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
