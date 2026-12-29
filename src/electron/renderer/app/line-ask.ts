/**
 * The LLM on one line of the summary (docs/design/notes.md "AI on one line"): asked from the line's menu, answered in a card
 * below the line. Nothing changes until the user takes the answer, which is then an edit like a typed one.
 * The card finds its line by number and text, as edits do (line-edit.ts); a line changed or gone meanwhile takes it away.
 */
import { $, B, S } from "./state.js";
import { type Html, html, setHtml, trusted } from "./html.js";
import { ICON, tr } from "./ui.js";
import { closeMenu } from "./actions.js";
import { lineOf, sendEdit, settled, settleLine } from "./line-edit.js";
import { renderMain } from "./shell.js";
import { inline, summaryLine } from "./markdown.js";

type Ask = NonNullable<typeof S.lineAsk>;

/** A tick is not a change of the line. */
const untick = (l: string) => l.replace(/^(\s*[-*•]\s+)\[[xX]\]/, "$1[ ]").trimEnd();

/** Where the line asked about is now; -1 = changed or gone. */
function at(a: Ask, summary: string): number {
  const lines = summary.split("\n").map(untick);
  const was = untick(a.was);
  return lines[a.line] === was ? a.line : lines.indexOf(was);
}

/** The card and its line, for the summary (markdown.ts). */
export function lineAsk(d: MeetingDetail): { line: number; card: Html } | null {
  const a = S.lineAsk;
  if (!a || a.id !== d.id || !d.summary) return null;
  const line = at(a, d.summary);
  return line < 0 ? null : { line, card: card(a) };
}

const button = (action: string, label: string, primary = false) =>
  html`<button class="btn${primary ? " primary" : ""}" data-action="${action}">${label}</button>`;

/** "(Tôi) …" ("(Me) …" in English notes) is shown by the user's name, as in the list. */
function shown(s: string, first: boolean): string {
  const name = S.st?.profileName.trim();
  return first && name ? s.replace(/^\((?:Tôi|Me)(?=[,)])/u, `(${name}`) : s;
}

function card(a: Ask): Html {
  const keep = button("askClose", tr("Keep the line"));
  const close = button("askClose", tr("Close"));
  const box = (icon: Html, head: string, body: Html | "", actions: Html) =>
    html`<div class="ask-head">${icon}<span>${head}</span></div>${body}<div class="actions">${actions}</div>`;
  if (a.error !== null)
    return box(ICON.warn, tr("No answer"), html`<div class="ask-why">${a.error}</div>`, html`${button("askRetry", tr("Retry"))}${close}`);
  const p = a.result;
  if (!p) {
    const local = S.st?.llm.kind === "local";
    return box(
      html`<span class="spinner"></span>`,
      a.ask === "check" ? tr("Checking against the transcript…") : tr("Making it shorter…"),
      local ? html`<div class="ask-why">${tr("The model on this computer is loaded first. This can take a minute.")}</div>` : "",
      button("askClose", tr("Cancel")),
    );
  }
  const why = p.reason ? html`<div class="ask-why">${p.reason}</div>` : "";
  const partly = p.partial
    ? html`<div class="ask-why">${tr("Only the parts of the transcript that concern this line were read.")}</div>`
    : "";
  const quotes = p.evidence.map((e) => html`<div class="ask-quote">${inlineTime(e.t)} <b>${e.who}:</b> ${e.text}</div>`);
  const todo = !!summaryLine(a.was)?.todo;
  switch (p.verdict) {
    case "change": {
      const diff = p.diff.map((x, i) => {
        const s = shown(x.s, i === 0 || (i === 1 && p.diff[0]!.k === "del"));
        return x.k === "same" ? html`${s} ` : x.k === "del" ? html`<del>${s}</del> ` : html`<ins>${s}</ins> `;
      });
      const lost = p.lost.length
        ? html`<div class="ask-why warn">${tr("These numbers are no longer in it: {list}", { list: p.lost.join(", ") })}</div>`
        : "";
      return box(
        ICON.info,
        a.ask === "check" ? tr("Suggested correction") : tr("Shorter version"),
        html`<div class="ask-new">${diff}</div>${lost}${why}${quotes}${partly}`,
        html`${button("askTake", tr("Use this"), true)}${keep}`,
      );
    }
    case "not-task":
      return box(
        ICON.info,
        tr("This may not be a task for anyone"),
        html`${why}${quotes}${partly}`,
        html`${todo ? button("askTake", tr("Turn into a plain point"), true) : ""}${keep}`,
      );
    case "not-said":
      return box(
        ICON.info,
        tr("Not found in the transcript"),
        html`${why}${partly}`,
        html`${button("askTake", tr("Delete the line"))}${keep}`,
      );
    case "unsure":
      return box(
        ICON.info,
        tr("No clear answer"),
        html`<div class="ask-why">${tr("The model wanted a change but named no sentence of the transcript for it, so it is not shown.")}</div>`,
        html`${button("askRetry", tr("Retry"))}${close}`,
      );
    case "same":
      return a.ask === "check"
        ? box(ICON.check, tr("Matches the transcript"), html`${why}${quotes}${partly}`, close)
        : box(ICON.check, tr("This line is already short"), "", close);
  }
}

/** The same button as a timestamp of the summary. */
const inlineTime = (t: number) => {
  const s = Math.floor(t);
  const two = (n: number) => String(n).padStart(2, "0");
  return trusted(inline(`[${two(Math.floor(s / 3600))}:${two(Math.floor((s % 3600) / 60))}:${two(s % 60)}]`));
};

/** Show the card as it is now. In place when it is on the page: a line being typed elsewhere is not disturbed. */
function draw(): void {
  const el = $("#lineAsk");
  const a = S.lineAsk;
  if (el && a) setHtml(el, card(a));
  else if (S.detail) renderMain(!S.lineEdit);
}

async function ask(kind: Ask["ask"], id: string, line: number, was: string): Promise<void> {
  const a: Ask = { id, line, was, ask: kind, result: null, error: null };
  S.lineAsk = a;
  renderMain(true);
  $("#lineAsk")?.scrollIntoView({ block: "nearest" });
  const r = await B.askLine(id, { line, was }, kind).catch((e: Error) => ({ ok: false as const, error: e.message, canceled: false }));
  if (S.lineAsk !== a) return; // closed, or another line asked about
  if (r.ok) a.result = r.proposal;
  else if (r.canceled) S.lineAsk = null;
  else a.error = r.error;
  if (S.detail?.id === id) draw();
}

function drop(): void {
  S.lineAsk = null;
  renderMain(!S.lineEdit);
  $("#lineAsk")?.remove(); // not redrawn while a line is being typed
}

/** Take the answer: the edit it stands for. */
async function take(): Promise<void> {
  const a = S.lineAsk;
  const p = a?.result;
  if (!a || !p || !(await settleLine()) || S.lineAsk !== a || S.detail?.id !== a.id) return;
  const n = at(a, S.detail.summary ?? "");
  if (n < 0) return drop();
  const where = { line: n, was: lineOf(n)! };
  const ok =
    p.verdict === "change"
      ? await sendEdit(a.id, { op: "text", ...where, text: p.text }, tr("Line changed"))
      : await sendEdit(a.id, { op: p.verdict === "not-task" ? "convert" : "delete", ...where });
  if (ok) drop();
}

export async function askAction(action: string, el: HTMLElement): Promise<void> {
  const a = S.lineAsk;
  switch (action) {
    case "askTake":
      return take();
    case "askClose":
      if (a && !a.result && a.error === null) void B.cancelAskLine();
      return drop();
    case "askRetry":
      if (a && S.detail?.id === a.id) await ask(a.ask, a.id, a.line, a.was);
      return;
    case "lineCheck":
    case "lineShorten": {
      const id = S.detail?.id;
      closeMenu();
      const n = await settled(Number(el.dataset.line!));
      if (n === null || !id || S.detail?.id !== id) return;
      return ask(action === "lineCheck" ? "check" : "shorten", id, n, lineOf(n)!);
    }
  }
}
