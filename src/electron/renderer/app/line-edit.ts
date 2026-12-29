/**
 * Editing the summary line by line (docs/design/notes.md "Editing the summary"): click the words to change them, those of a
 * heading too, the grip before a line for its menu. The rules are in main (domain/output/summary-edit.ts); this module holds
 * the text being typed.
 *
 * What is typed is in S.lineEdit, not only in the page, so a re-render keeps it. The page is not redrawn between a
 * press and its click: leaving the editor by clicking a button must still click that button.
 */
import { $, B, S } from "./state.js";
import { html } from "./html.js";
import { toast, tr } from "./ui.js";
import { closeMenu, loadMeetings, showMenu } from "./actions.js";
import { summaryPeople } from "./meeting.js";
import { renderMain } from "./shell.js";
import { plain, toRuns } from "./marks.js";
import { TS_RE, isSub, summaryLine, todoOwner } from "./markdown.js";
import { format, type Mark, placeOf, richText, select } from "./rich.js";
import { headingText } from "./todo-heading.js";

const UNDO_MS = 8000;

export const lineOf = (n: number) => S.detail?.summary?.split("\n")[n]?.replace(/\r$/, "");
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

/** Runs `f` now, or once the mouse button held down is up and its click was handled. */
function afterPress(f: () => void): void {
  if (S.pressing) S.afterPress.push(f);
  else f();
}

/** Open the editor on line `n`, or for a new line: below `n`, or at the end of the action items (`n` null). */
export function startLine(kind: "text" | "heading" | "below" | "todo", n: number | null, at: { x: number; y: number } | null = null): void {
  const d = S.detail;
  if (!d?.canEdit) return;
  const raw = n === null ? "" : lineOf(n);
  const line = raw === undefined ? null : summaryLine(raw);
  const heading = kind === "heading" ? headingText(raw ?? "") : null;
  if (n !== null && !line && heading === null) return;
  let text = heading === null ? "" : oneLine(plain(toRuns(heading)));
  let me: { shown: string; raw: string } | null = null;
  if (kind === "text" && line) {
    text = oneLine(line.text.replace(TS_RE, ""));
    // "Tôi" is shown by the user's name: typed under that name, saved as "Tôi" again.
    const owner = line.todo ? todoOwner(text, summaryPeople(d)) : null;
    if (owner?.toi) {
      const [head, tail] = [text.slice(0, owner.toi.at), text.slice(owner.toi.at + owner.toi.len)];
      me = { shown: head + owner.label, raw: text.slice(0, owner.toi.at + owner.toi.len) };
      text = head + owner.label + tail;
    }
  }
  // Below a line that has others under it: the first of those.
  const sub = isSub(raw ?? "") || (kind === "below" && isSub(lineOf(n! + 1) ?? ""));
  // A new line has no owner yet: a filter by person would hide it.
  if (kind === "below" || kind === "todo") S.todoWho = "";
  S.lineEdit = { id: d.id, kind, line: n ?? -1, was: raw ?? "", from: text, text, me, sub, wasSub: isSub(raw ?? ""), saving: null };
  renderMain(true);
  focusLine(at);
}

/** Cursor into the editor: where the click was, at a character, or at the end. */
export function focusLine(at: { x: number; y: number } | number | null): void {
  const el = $("#lineEditor");
  if (!el) return;
  el.focus({ preventScroll: at !== null });
  const sel = window.getSelection();
  if (!sel) return;
  if (typeof at === "number") {
    select(el, { line: 0, col: at });
    return;
  }
  let r = at && document.caretRangeFromPoint(at.x, at.y);
  if (!r || !el.contains(r.startContainer)) {
    r = document.createRange();
    r.selectNodeContents(el);
    r.collapse(false);
  }
  sel.removeAllRanges();
  sel.addRange(r);
}

/** Where the cursor is in the editor, for renderMain to put it back; null = not there. */
export function lineCaret(): number | null {
  const el = $("#lineEditor");
  const sel = window.getSelection();
  return el && document.activeElement === el && sel?.focusNode && el.contains(sel.focusNode)
    ? placeOf(el, sel.focusNode, sel.focusOffset).col
    : null;
}

/** Bold or italic on words selected in line `n` without its editor open: it opens, with the same words selected. */
export async function formatLine(n: number, from: number, to: number, m: Mark): Promise<void> {
  const id = S.detail?.id;
  const line = await settled(n);
  if (line === null || S.detail?.id !== id) return;
  startLine("text", line);
  const el = $("#lineEditor");
  if (!el) return;
  select(el, { line: 0, col: from }, { line: 0, col: to });
  format(m);
}

function cancelLine(): void {
  S.lineEdit = null;
  renderMain(true);
}

/** Save what is typed. Nothing changed, or a new line or a heading left empty: just closes. Emptied: the line is deleted. */
export function commitLine(): Promise<void> {
  const e = S.lineEdit;
  if (!e) return Promise.resolve();
  e.saving ??= save(e);
  return e.saving;
}

async function save(e: NonNullable<typeof S.lineEdit>): Promise<void> {
  const typed = oneLine(e.text);
  // The name may have become bold.
  const marks = /^\*{0,3}/.exec(typed)![0];
  const bare = (s: string) => s.replace(/^\*{0,3}/, "");
  const mine = e.me && bare(typed).startsWith(bare(e.me.shown));
  const text = mine ? marks + bare(e.me!.raw) + bare(typed).slice(bare(e.me!.shown).length) : typed;
  const at = { line: e.line, was: e.was };
  const level = e.sub === e.wasSub ? {} : { sub: e.sub };
  const edit: SummaryEdit | null =
    (typed === e.from && (e.sub === e.wasSub || !typed)) || (!typed && e.kind !== "text")
      ? null
      : !typed
        ? { op: "delete", ...at }
        : e.kind === "todo"
          ? { op: "todo", text, ...level }
          : { op: e.kind, ...at, text, ...level };
  const ok = !edit || (await sendEdit(e.id, edit));
  await new Promise<void>((done) =>
    afterPress(() => {
      e.saving = null;
      // Not saved: the editor stays, with the text.
      if (ok && S.lineEdit === e) S.lineEdit = null;
      if (S.detail?.id === e.id) renderMain(true);
      done();
    }),
  );
}

/** How many lines are under line `n`. */
function linesUnder(n: number): number {
  let to = n + 1;
  while (!isSub(lineOf(n) ?? "") && isSub(lineOf(to) ?? "")) to++;
  return to - n - 1;
}

/** One edit to main. The summary shown is what main saved. `done`: said with "Undo". */
export async function sendEdit(id: string, edit: SummaryEdit, done?: string): Promise<boolean> {
  const under = edit.op === "delete" ? linesUnder(edit.line) : 0;
  const r = await B.editSummary(id, edit).catch((e: Error) => ({ ok: false, error: e.message, summary: undefined, to: undefined }));
  if (!r.ok || r.summary === undefined) {
    toast(r.error ?? tr("Could not save."), 5000);
    return false;
  }
  // Dropped where it was.
  if (edit.op === "move" && r.summary === S.detail?.summary) return true;
  saved(id, r.summary);
  if (edit.op === "move")
    toast(r.to ? tr("Moved to “{section}”", { section: r.to }) : tr("Line moved"), UNDO_MS, { action: "undoSummary", label: tr("Undo") });
  if (done) toast(done, UNDO_MS, { action: "undoSummary", label: tr("Undo") });
  if (edit.op === "delete")
    toast(under ? tr("Line deleted, with the {n} under it", { n: under }) : tr("Line deleted"), UNDO_MS, {
      action: "undoSummary",
      label: tr("Undo"),
    });
  if (edit.op === "convert")
    toast(tr("Moved to “{section}”", { section: r.to ?? "" }), UNDO_MS, { action: "undoSummary", label: tr("Undo") });
  return true;
}

function saved(id: string, summary: string): void {
  S.summaryRev++;
  if (S.detail?.id === id) {
    S.detail.summary = summary;
    const v = S.detail.summaries[S.detail.activeSummary];
    if (v) v.edited = true;
  }
  void loadMeetings(); // the list shows each meeting's progress
}

/** What is typed is saved first; false when it could not be, and the editor is still open. */
export async function settleLine(): Promise<boolean> {
  await commitLine();
  return !S.lineEdit;
}

/** Line `n` of the summary as it is now, after saving the line being typed (which may have moved it); null = gone. */
export async function settled(n: number): Promise<number | null> {
  const raw = lineOf(n);
  if (!(await settleLine()) || raw === undefined) return null;
  if (lineOf(n) === raw) return n;
  const i = S.detail?.summary?.split("\n").indexOf(raw) ?? -1;
  return i < 0 ? null : i;
}

export async function lineAction(action: string, el: HTMLElement): Promise<void> {
  const id = S.detail?.id;
  if (!id) return;
  if (action === "undoSummary") {
    $("#toast")!.hidden = true;
    if (!(await settleLine())) return;
    const r = await B.undoSummary(id);
    if (!r.ok || r.summary === undefined) return toast(r.error ?? tr("Could not save."), 4000);
    saved(id, r.summary);
    return renderMain(true);
  }
  if (action === "lineTodo") {
    if (await settleLine()) startLine("todo", null);
    return;
  }
  const at = S.lastClick;
  // Selecting text to copy is not a click to edit.
  if (action === "lineEdit" && !window.getSelection()?.isCollapsed) return;
  const menu = $("#menu")!;
  const wasOpen = !menu.hidden && menu.dataset.for === `line:${el.dataset.line}`;
  closeMenu();
  const n = await settled(Number(el.dataset.line!));
  if (n === null || S.detail?.id !== id) return;
  switch (action) {
    case "lineEdit":
      return startLine(headingText(lineOf(n)!) === null ? "text" : "heading", n, at);
    case "lineBelow":
      return startLine("below", n);
    case "lineConvert":
    case "lineDelete":
      if (await sendEdit(id, { op: action === "lineDelete" ? "delete" : "convert", line: n, was: lineOf(n)! })) renderMain(true);
      return;
    case "lineMenu": {
      const grip = document.querySelector<HTMLElement>(`.grip[data-line="${n}"]`);
      const line = summaryLine(lineOf(n)!);
      if (!grip || !line || wasOpen) return;
      menu.dataset.for = `line:${n}`;
      const item = (a: string, label: string, cls = "") =>
        html`<button class="${cls}" data-action="${a}" data-line="${n}">${label}</button>`;
      showMenu(
        grip,
        [
          item("lineEdit", tr("Edit")),
          item("lineBelow", tr("Add a line below")),
          item("lineConvert", line.todo ? tr("Turn into a plain point") : tr("Turn into an action item")),
          html`<hr>`,
          item("lineCheck", tr("Check against the transcript")),
          item("lineShorten", tr("Make it shorter")),
          html`<hr>`,
          item("lineDelete", tr("Delete"), "danger"),
        ],
        { left: true },
      );
    }
  }
}

/** Tab: under the line above; Shift+Tab: back. Saved with the words. Nothing is redrawn: the cursor stays. */
function indentLine(el: HTMLElement, sub: boolean): void {
  const row = el.closest("li");
  const above = row?.previousElementSibling;
  if (!S.lineEdit || !row || (sub && !(above instanceof HTMLLIElement))) return;
  S.lineEdit.sub = sub;
  row.classList.toggle("sub", sub);
}

export function installLineEdit(): void {
  document.addEventListener("input", (e) => {
    const t = e.target as HTMLElement;
    if (t.id === "lineEditor" && S.lineEdit) S.lineEdit.text = richText(t);
  });
  document.addEventListener("keydown", (e) => {
    const t = e.target as HTMLElement;
    if (t.id !== "lineEditor") return;
    const tab = e.key === "Tab" && !e.metaKey && !e.ctrlKey && !e.altKey;
    if (tab) e.preventDefault();
    // While an input method composes, Enter and Escape are its own.
    if (e.isComposing || S.composing) return;
    if (tab) indentLine(t, !e.shiftKey);
    if (e.key === "Enter") {
      e.preventDefault();
      void commitLine();
    }
    if (e.key === "Escape") {
      e.preventDefault();
      cancelLine();
    }
  });
  document.addEventListener(
    "blur",
    (e) => {
      // Redrawn (renderMain) is not left.
      if (e.target instanceof HTMLElement && e.target.id === "lineEditor" && !S.drawing) void commitLine();
    },
    true,
  );
  const up = () => {
    if (!S.pressing) return;
    S.pressing = false;
    // The click comes in the same task as the release.
    setTimeout(() => {
      for (const f of S.afterPress.splice(0)) f();
    }, 0);
  };
  document.addEventListener("pointerdown", () => (S.pressing = true), true);
  document.addEventListener("pointerup", up, true);
  document.addEventListener("pointercancel", up, true);
  window.addEventListener("blur", up);
  window.addEventListener("beforeunload", () => void commitLine());
}
