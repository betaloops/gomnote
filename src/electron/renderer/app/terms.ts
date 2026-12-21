/**
 * Cài đặt → Thuật ngữ: the review queue of suggested terms, then the term library as one list A→Z (no groups:
 * the meeting's terms are found in what is said), with a search and an "add" field, then the
 * ignore list. Data: S.terms (src/app/terms.ts).
 */
import { $, B, S } from "./state.js";
import { EMPTY, html, type Html } from "./html.js";
import { ICON, toast, tr } from "./ui.js";
import { fold } from "./search.js";
import { renderMain } from "./shell.js";

type Queued = TermsView["queue"][number];

export async function loadTerms(): Promise<void> {
  S.terms = await B.getTerms();
}

/** Render key of the view: rebuilt only when the library or the queue change (the search filters in place). */
export function termsKey(): string {
  return `terms:${JSON.stringify(S.terms)}:${S.termsIgnoredOpen}`;
}

export function viewTerms(): Html {
  const t = S.terms;
  if (!t) return html`<div class="terms"></div>`;
  return html`<div class="terms">
    <div class="note note-top">${ICON.info}<span>${tr("Terms help speech recognition spell work words right (KPI, deadline, the names of your products). While you record, the app finds the library terms people say and puts them in the hint sentence on its own. Changes apply to the next recording.")}</span></div>
    ${queueSec(t)}
    <div class="sec sec-gap">${tr("Library · {n}", { n: t.terms.length })}</div>
    <div class="tl-bar">
      <input id="termSearch" class="input" type="search" placeholder="${tr("Search…")}" value="${S.termsQuery}" spellcheck="false" autocomplete="off" aria-label="${tr("Search terms")}">
      <input id="newTerm" class="input" placeholder="${tr("Add a term, Enter to save")}" maxlength="60" spellcheck="false" autocomplete="off">
    </div>
    ${library(t.terms)}
    ${ignoredSec(t)}
  </div>`;
}

/** Heading letter of a term: A–Z, else "#" (digits, symbols). */
const letterOf = (term: string) => {
  const c = fold(term).charAt(0).toUpperCase();
  return c >= "A" && c <= "Z" ? c : "#";
};

const matches = (term: string, q: string) => !q || fold(term).includes(q);

/** The library in letter sections; a search hides what does not match (filterTerms keeps it so while typing). */
function library(terms: string[]): Html {
  if (!terms.length)
    return html`<div class="tl-empty">${tr("No terms yet. Add the words your team says that speech recognition gets wrong.")}</div>`;
  const q = fold(S.termsQuery.trim());
  const by = new Map<string, string[]>();
  for (const term of terms) by.set(letterOf(term), [...(by.get(letterOf(term)) ?? []), term]);
  const letters = [...by.keys()].sort((a, b) => (a === "#" ? 1 : b === "#" ? -1 : a.localeCompare(b)));
  const none = terms.every((x) => !matches(x, q));
  return html`<div class="group-card tl-list">${letters.map((l) => {
    const list = by.get(l)!;
    return html`<div class="tl-letter"${list.some((x) => matches(x, q)) ? "" : " hidden"}><div class="tl-head">${l}</div><div class="tg-terms">${list.map(
      (x) =>
        html`<span class="term-chip" data-k="${fold(x)}"${matches(x, q) ? "" : " hidden"}>${x}<button class="x" data-action="termRemove" data-term="${x}" title="${tr("Delete from the library")}" aria-label="${tr("Remove “{term}”", { term: x })}">${ICON.close}</button></span>`,
    )}</div></div>`;
  })}<div class="tl-none"${none ? "" : " hidden"}>${tr("No term matches.")}</div></div>`;
}

/** Search typed: hide the chips (and letters) that do not match, without rebuilding the view (the field keeps focus). */
export function filterTerms(q: string): void {
  S.termsQuery = q;
  const f = fold(q.trim());
  let any = false;
  for (const sec of document.querySelectorAll<HTMLElement>(".tl-letter")) {
    let shown = 0;
    for (const chip of sec.querySelectorAll<HTMLElement>(".term-chip")) {
      const on = !f || (chip.dataset.k ?? "").includes(f);
      chip.hidden = !on;
      if (on) shown++;
    }
    sec.hidden = !shown;
    if (shown) any = true;
  }
  const none = $<HTMLElement>(".tl-none");
  if (none) none.hidden = any;
}

function queueSec(t: TermsView): Html {
  if (!t.queue.length) return EMPTY;
  return html`<div class="sec sec-gap">${tr("Waiting for review · {n}", { n: t.queue.length })}</div>
    <div class="group-card q-list">${t.queue.map(queueRow)}</div>`;
}

function queueRow(q: Queued): Html {
  const m = q.meetings[0];
  const more = q.meetings.length - 1;
  return html`<div class="q-row">
    ${
      q.like
        ? html`<div class="q-like">${tr("Is this “{term}”, misheard?", { term: q.like })}
            <button class="btn primary" data-action="termVariant" data-key="${q.key}" data-term="${q.term}" data-like="${q.like}" title="${tr("From now on “{heard}” is corrected to “{term}”.", { heard: q.term, term: q.like })}">${tr("Yes, it’s {term}", { term: q.like })}</button></div>`
        : EMPTY
    }
    <div class="q-main">
      <input class="input q-spell" data-q-spell="${q.key}" value="${q.term}" maxlength="60" spellcheck="false" aria-label="${tr("Spelling")}">
      <button class="btn${q.like ? "" : " primary"}" data-action="termAccept" data-key="${q.key}">${q.like ? tr("Add as a new term") : tr("Add")}</button>
      <button class="btn" data-action="termDismiss" data-key="${q.key}" data-term="${q.term}">${tr("Don’t suggest again")}</button>
    </div>
    ${
      m
        ? html`<div class="q-src">${m.quote ? html`<span class="q-quote">“${m.quote}”</span> — ` : ""}<button class="link" data-action="open" data-id="${m.id}">${m.title}</button>${
            more > 0 ? html` <span class="q-more">${tr("and {n} other meetings", { n: more })}</span>` : ""
          }</div>`
        : EMPTY
    }
  </div>`;
}

function ignoredSec(t: TermsView): Html {
  if (!t.ignored.length) return EMPTY;
  const head = html`<button class="link ign-toggle" data-action="termIgnoredToggle">${tr("Not suggested again ({n})", { n: t.ignored.length })}</button>`;
  if (!S.termsIgnoredOpen) return html`<div class="ign">${head}</div>`;
  return html`<div class="ign">${head}<div class="tg-terms">${t.ignored.map(
    (x) =>
      html`<span class="term-chip out">${x}<button class="x" data-action="termUnignore" data-term="${x}" title="${tr("Suggest again")}" aria-label="${tr("Suggest “{term}” again", { term: x })}">${ICON.plus}</button></span>`,
  )}</div></div>`;
}

// ───────────────────────── actions ─────────────────────────

/** Take an edit's result: the new view, or an error toast (the view stays as it was when the library cannot be read). */
function took(r: { ok: boolean; error?: string; terms?: TermsView }): boolean {
  if (r.terms) S.terms = r.terms;
  if (!r.ok && r.error) toast(r.error, 4000);
  renderMain();
  return r.ok;
}

/** Clicks of the view; false = not one of its actions. */
export async function termsAct(action: string, el: HTMLElement): Promise<boolean> {
  switch (action) {
    case "termRemove":
      took(await B.removeTerm(el.dataset.term ?? ""));
      return true;
    case "termAccept": {
      const key = el.dataset.key ?? "";
      const spelled = $<HTMLInputElement>(`[data-q-spell="${CSS.escape(key)}"]`)?.value.trim() ?? "";
      if (took(await B.acceptTerm(key, spelled))) toast(tr("Added “{term}”", { term: spelled }));
      return true;
    }
    case "termVariant": {
      const like = el.dataset.like ?? "";
      if (took(await B.confirmTermVariant(el.dataset.key ?? "", el.dataset.term ?? "", like)))
        toast(tr("“{heard}” will be corrected to “{term}”", { heard: el.dataset.term ?? "", term: like }));
      return true;
    }
    case "termDismiss":
      took(await B.dismissTerm(el.dataset.key ?? "", el.dataset.term ?? ""));
      return true;
    case "termUnignore":
      took(await B.unignoreTerm(el.dataset.term ?? ""));
      return true;
    case "termIgnoredToggle":
      S.termsIgnoredOpen = !S.termsIgnoredOpen;
      renderMain();
      return true;
  }
  return false;
}

/** Enter in the "add a term" field: add it (the field is emptied and keeps focus for the next one). */
export async function addTermFrom(input: HTMLInputElement): Promise<void> {
  const v = input.value.trim();
  if (!v) return;
  if (took(await B.addTerm(v))) {
    const field = $<HTMLInputElement>("#newTerm");
    if (field) {
      field.value = "";
      field.focus();
    }
    toast(tr("Added “{term}”", { term: v }));
  }
}
