/**
 * Cài đặt → Mẫu tóm tắt: the templates as cards, and the editor of one template with a preview of the summary it gives
 * (docs/design/summary-templates.md). Main checks and cleans what is saved (app/templates.ts TemplateService).
 */
import { $, B, S } from "./state.js";
import { EMPTY, html, setHtml, type Html } from "./html.js";
import { ICON, templates, toast, tr } from "./ui.js";
import { renderMain } from "./shell.js";
import { closeMenu, showMenu } from "./actions.js";

/** = TEMPLATE_LIMITS (domain/prompts/templates.ts; the renderer compiles only src/electron). Main checks them again. */
const LIM = { name: 60, hint: 200, sections: 10, heading: 80, guide: 400, rules: 2000 } as const;

type Section = TemplateDraft["sections"][number];

/**
 * What the pane shows: the list, or the editor. Text typed is in S.tplEdit (read from the form on every input) and is not
 * part of the key: typing never re-renders the form, only the preview (patchPreview).
 */
export function tplKey(): string {
  const e = S.tplEdit;
  // The editor does not show the list: one that changes by itself (sync) must not take the cursor away.
  return `tpl:${e ? (e.id ?? "new") : "-"}:${S.tplRev}:${e ? "" : JSON.stringify(S.st?.templates ?? [])}`;
}

export function viewTemplates(): Html {
  return S.tplEdit ? editor(S.tplEdit) : list();
}

export function tplTitle(): string {
  if (!S.tplEdit) return tr("Summary templates");
  return S.tplEdit.id ? tr("Edit template") : tr("New template");
}

/** Right side of the pane's header: "New template", or Save / Cancel of the editor (always in sight). */
export function tplTools(): Html {
  if (!S.tplEdit)
    return html`<button class="btn primary" data-action="tplNew" aria-haspopup="menu">${ICON.plus}${tr("New template")}</button>`;
  if (S.tplLeaving)
    return html`<span class="tpl-ask" role="alert">${tr("Discard your changes?")}</span><button class="btn" data-action="tplStay">${tr("Keep editing")}</button><button class="btn danger" data-action="tplDiscard">${tr("Discard")}</button>`;
  return html`<button class="btn" data-action="tplCancel">${tr("Cancel")}</button><button class="btn primary" data-action="tplSave" title="${tr("Save (⌘S)")}">${tr("Save")}</button>`;
}

// ───────────────────────── list ─────────────────────────

/** "người báo cáo" → "Người báo cáo": a repeating section is stored as what repeats, in lower case. */
const cap = (s: string) => s.charAt(0).toLocaleUpperCase() + s.slice(1);

function outline(x: TemplateItem): Html {
  if (!x.sections.length) return html`<span class="tpl-chip free">${tr("The AI groups by topic")}</span>`;
  return html`${x.sections.map((s) => html`<span class="tpl-chip">${s.each ? tr("Each {what}", { what: s.heading }) : s.heading}</span>`)}`;
}

function card(x: TemplateItem): Html {
  // "General" is the measured default: opening it starts a copy.
  const fixed = x.builtIn && !x.editable;
  return html`<div class="tpl-item-card">
    <button class="tpl-open" data-action="${fixed ? "tplCopy" : "tplEdit"}" data-id="${x.id}"><span class="tpl-title">${x.name}</span></button>
    ${fixed ? html`<span class="tpl-tag">${tr("Default")}</span>` : EMPTY}${x.edited ? html`<span class="tpl-tag">${tr("Edited")}</span>` : EMPTY}
    <button class="btn icon tpl-more" data-action="tplMenu" data-id="${x.id}" title="${tr("More")}" aria-label="${tr("More actions for “{name}”", { name: x.name })}" aria-haspopup="menu">${ICON.more}</button>
    ${x.hint ? html`<p>${x.hint}</p>` : EMPTY}
    <div class="tpl-chips">${outline(x)}</div>
  </div>`;
}

function list(): Html {
  const own = templates().filter((x) => !x.builtIn);
  return html`
    <p class="tpl-lead">${tr("A template decides which sections a meeting’s summary has. Pick one for a meeting or a whole folder; open one here to make it fit how you work.")}</p>
    ${own.length ? html`<h2 class="tpl-h">${tr("My templates")}</h2><div class="tpl-grid">${own.map(card)}</div>` : EMPTY}
    <h2 class="tpl-h">${tr("Ready to use")}</h2>
    <div class="tpl-grid">${templates()
      .filter((x) => x.builtIn)
      .map(card)}</div>`;
}

/** "New template": an empty one, or a copy of an existing one to start from. */
function newMenu(anchor: HTMLElement): void {
  showMenu(anchor, [
    html`<button class="tpl-item" data-action="tplBlank"><span class="grow"><span class="tpl-name">${tr("Blank template")}</span><span class="tpl-hint">${tr("Choose every section yourself.")}</span></span></button><hr>`,
    html`<div class="menu-head">${tr("Start from a copy of")}</div>`,
    ...templates().map((x) => html`<button data-action="tplCopy" data-id="${x.id}">${x.name}</button>`),
  ]);
}

function cardMenu(anchor: HTMLElement, x: TemplateItem): void {
  const editable = !x.builtIn || x.editable;
  showMenu(anchor, [
    editable ? html`<button data-action="tplEdit" data-id="${x.id}">${tr("Edit")}</button>` : "",
    html`<button data-action="tplCopy" data-id="${x.id}">${tr("Duplicate")}</button>`,
    x.edited ? html`<hr><button data-action="tplDelete" data-id="${x.id}">${tr("Restore the original")}…</button>` : "",
    x.builtIn ? "" : html`<hr><button class="danger" data-action="tplDelete" data-id="${x.id}">${tr("Delete")}…</button>`,
  ]);
}

// ───────────────────────── editor ─────────────────────────

/** Sections to add with one click: filled in, then edited like any other. */
const ideas = (): Section[] => [
  { heading: tr("Decisions"), guide: tr("What was decided, who decided, and why if they said so."), each: false },
  { heading: tr("Problems to solve"), guide: tr("What is stuck, who can help, and how if it was discussed."), each: false },
  { heading: tr("Key numbers"), guide: tr("The main numbers, with what they are compared to if it was said."), each: false },
  { heading: tr("Open questions"), guide: tr("Questions raised that nobody answered yet."), each: false },
  { heading: tr("person speaking"), guide: tr("The main points that person made."), each: true },
];

const same = (a: string, b: string) => a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase();

/** Ideas not in the template yet (one repeating section at most). */
const openIdeas = (e: TemplateDraft) =>
  ideas()
    .map((s, n) => ({ s, n }))
    .filter(({ s }) => !e.sections.some((x) => same(x.heading, s.heading) || (s.each && x.each)));

const toggle = (action: string, on: boolean, label: string, i = -1) =>
  html`<button class="tpl-switch" type="button" role="switch" aria-checked="${on}" data-action="${action}" data-i="${i}"><i aria-hidden="true"></i><span>${label}</span></button>`;

/** The message under the field it is about (S.tplStatus.at = the field's id); "" = about the whole form. */
const errorAt = (id: string) =>
  S.tplStatus?.at === id ? html`<span class="tpl-err" id="${id}Err" role="alert">${S.tplStatus.text}</span>` : EMPTY;

const invalid = (id: string) => (S.tplStatus?.at === id ? "true" : "false");

function sectionCard(e: TemplateDraft, s: Section, i: number): Html {
  const id = `tplH${i}`;
  // Only one section can repeat: the others do not offer it.
  const other = !s.each && e.sections.some((x) => x.each);
  const input = html`<input id="${id}" class="input" data-tpl="heading" maxlength="${LIM.heading}" placeholder="${
    s.each ? tr("e.g. person, team, question") : tr("Section title, e.g. Decisions")
  }" value="${s.heading}" spellcheck="false" autocomplete="off" aria-label="${s.each ? tr("What repeats") : tr("Section title")}" aria-invalid="${invalid(id)}">`;
  return html`<div class="tpl-group" data-i="${i}">
    <div class="tpl-group-head">
      ${s.each ? html`<label class="tpl-each" for="${id}">${tr("For each")}</label>` : EMPTY}${input}
      <button class="btn icon" data-action="tplGroupUp" data-i="${i}" title="${tr("Move up")}" aria-label="${tr("Move up")}"${i === 0 ? " disabled" : ""}>↑</button>
      <button class="btn icon" data-action="tplGroupDown" data-i="${i}" title="${tr("Move down")}" aria-label="${tr("Move down")}"${i === e.sections.length - 1 ? " disabled" : ""}>↓</button>
      <button class="btn icon" data-action="tplGroupDel" data-i="${i}" title="${tr("Remove section")}" aria-label="${tr("Remove section")}">${ICON.close}</button>
    </div>
    ${errorAt(id)}
    <textarea class="input tpl-text" data-tpl="guide" rows="2" maxlength="${LIM.guide}" placeholder="${tr("What should the AI write here? E.g. what was decided, who decided, by when.")}" spellcheck="false" aria-label="${tr("What the AI writes here")}">${s.guide}</textarea>
    ${other ? EMPTY : toggle("tplEach", s.each, tr("Repeat: one section per person, team or question"), i)}
  </div>`;
}

function builtInNote(e: TemplateDraft): Html {
  const x = templates().find((t) => t.id === e.id);
  if (!x?.builtIn) return EMPTY;
  return html`<div class="tpl-note">${ICON.info}<span class="grow">${
    x.edited
      ? tr("You changed this template. Meetings and folders that use it follow your version.")
      : tr("Your changes apply to every meeting and folder that uses this template. You can restore the original at any time.")
  }</span>${x.edited ? html`<button class="btn" data-action="tplDelete" data-id="${x.id}">${tr("Restore the original")}…</button>` : EMPTY}</div>`;
}

function editor(e: TemplateDraft): Html {
  const more = openIdeas(e);
  const full = e.sections.length >= LIM.sections;
  return html`<div class="tpl-ed"><div class="tpl-form">
    ${S.tplStatus && !S.tplStatus.at ? html`<div class="banner" role="alert">${ICON.warn}<span>${S.tplStatus.text}</span></div>` : EMPTY}
    ${builtInNote(e)}
    <div class="tpl-field">
      <label for="tplName">${tr("Template name")}</label>
      <input id="tplName" class="input" data-tpl="name" maxlength="${LIM.name}" placeholder="${tr("e.g. Project review")}" value="${e.name}" spellcheck="false" autocomplete="off" aria-invalid="${invalid("tplName")}">
      ${errorAt("tplName")}
    </div>
    <div class="tpl-field">
      <label for="tplHint">${tr("When to use it")} <small>${tr("Optional")}</small></label>
      <input id="tplHint" class="input" data-tpl="hint" maxlength="${LIM.hint}" placeholder="${tr("e.g. Monthly progress meeting with the team")}" value="${e.hint}" spellcheck="false" autocomplete="off">
    </div>
    <div class="tpl-part">
      <h2 class="tpl-h">${tr("Sections of the summary")}</h2>
      <p>${tr("They appear in this order. A section the meeting did not touch is left out.")}</p>
    </div>
    ${
      e.sections.length
        ? e.sections.map((s, i) => sectionCard(e, s, i))
        : html`<div class="tpl-empty">${tr("No sections yet: the AI groups the summary by topic on its own. Add a section if you want a fixed layout.")}</div>`
    }
    ${
      full
        ? html`<p class="tpl-full">${tr("A template has at most {n} sections.", { n: LIM.sections })}</p>`
        : html`<div class="tpl-add"><button class="btn" data-action="tplGroupAdd">${ICON.plus}${tr("Add section")}</button>${more.map(
            ({ s, n }) =>
              html`<button class="tpl-idea" data-action="tplIdea" data-i="${n}">+ ${s.each ? tr("Each {what}", { what: s.heading }) : s.heading}</button>`,
          )}</div>`
    }
    ${e.sections.length ? toggle("tplOther", e.other, tr("Add an “Other” section at the end, so nothing is missed")) : EMPTY}
    <details class="tpl-extra"${S.tplMore ? " open" : ""}>
      <summary>${ICON.chev}<span>${tr("Extra instructions for the AI")}</span><small>${e.rules.trim() ? tr("Has instructions") : tr("Optional")}</small></summary>
      <textarea class="input tpl-text" data-tpl="rules" rows="5" maxlength="${LIM.rules}" placeholder="${tr("One per line, e.g. - Write numbers exactly as said.")}" spellcheck="false" aria-label="${tr("Extra instructions for the AI")}">${e.rules}</textarea>
      <p>${tr("Only for this kind of meeting. They win over the app’s usual way of writing.")}</p>
    </details>
  </div>
  <aside class="tpl-side" aria-label="${tr("Preview")}">
    <div class="tpl-side-head">${tr("Your summary will look like this")}</div>
    <div class="tpl-paper">${preview(e)}</div>
  </aside></div>`;
}

const bars = html`<i class="w92"></i><i class="w64"></i>`;

/** The summary's layout with this template: headings in order, and in each what the AI was asked to write. */
function preview(e: TemplateDraft): Html {
  const block = (h: string, body: Html, cls = "") => html`<div class="tpl-pv ${cls}"><h3>${h}</h3>${body}</div>`;
  const shown = e.sections.filter((s) => s.heading.trim() || s.guide.trim());
  const text = (s: Section) => (s.guide.trim() ? html`<p>${cap(s.guide.trim())}</p>` : bars);
  const blocks = shown.map((s) => {
    const h = cap(s.heading.trim());
    if (!s.each) return block(h || tr("Untitled section"), text(s), h ? "" : "untitled");
    const unit = h || tr("Person");
    return html`${block(`${unit} 1`, text(s), "each")}${block(`${unit} 2`, bars, "each")}`;
  });
  return html`${block(tr("Action items"), html`<ul><li></li><li></li></ul>`, "todos")}${
    shown.length ? blocks : [1, 2].map((n) => block(tr("Topic {n}", { n }), bars))
  }${shown.length && e.other ? block(tr("Other"), bars) : EMPTY}`;
}

/** The form's text into S.tplEdit (on every input, and before a change that re-renders the form). */
export function readTplForm(): void {
  const e = S.tplEdit;
  const form = $(".tpl-form");
  if (!e || !form) return;
  const val = (root: ParentNode, k: string) => root.querySelector<HTMLInputElement>(`[data-tpl="${k}"]`)?.value;
  e.name = val(form, "name") ?? e.name;
  e.hint = val(form, "hint") ?? e.hint;
  e.rules = val(form, "rules") ?? e.rules;
  for (const g of form.querySelectorAll<HTMLElement>(".tpl-group")) {
    const s = e.sections[Number(g.dataset.i)];
    if (!s) continue;
    s.heading = val(g, "heading") ?? s.heading;
    s.guide = val(g, "guide") ?? s.guide;
  }
  S.tplMore = form.querySelector<HTMLDetailsElement>(".tpl-extra")?.open ?? S.tplMore;
}

/** Typing in the form: keep the text, refresh the preview, clear the error being fixed. The form itself stays. */
export function tplTyped(): void {
  readTplForm();
  const paper = $(".tpl-paper");
  if (paper && S.tplEdit) setHtml(paper, preview(S.tplEdit));
  if (!S.tplStatus) return;
  S.tplStatus = null;
  for (const el of document.querySelectorAll(".tpl-err, .tpl-form > .banner")) el.remove();
  for (const el of document.querySelectorAll(".tpl-form [aria-invalid=true]")) el.setAttribute("aria-invalid", "false");
}

/** Re-render the pane (structure changed, or another view of it), then put the focus on `focus`. */
function reshape(focus = ""): void {
  S.tplRev++;
  renderMain();
  if (focus) document.querySelector<HTMLElement>(focus)?.focus();
}

function open(d: TemplateDraft): void {
  S.tplEdit = d;
  S.tplBase = JSON.stringify(d);
  S.tplStatus = null;
  S.tplLeaving = false;
  S.tplMore = false;
  reshape();
  $(".set-body")?.scrollTo(0, 0);
  if (!d.id) $<HTMLInputElement>("#tplName")?.select();
}

function close(): void {
  S.tplEdit = null;
  S.tplStatus = null;
  S.tplLeaving = false;
  reshape();
  $(".set-body")?.scrollTo(0, 0);
}

/** Leave the editor for the list; text changed since it opened is asked about first. false = not in the editor. */
export function leaveTpl(): boolean {
  if (S.route.view !== "settings" || S.setPane !== "templates" || !S.tplEdit) return false;
  readTplForm();
  if (JSON.stringify(S.tplEdit) === S.tplBase) close();
  else {
    S.tplLeaving = true;
    reshape('[data-action="tplStay"]');
  }
  return true;
}

/** What stops this template from being saved, at the field to fix (main checks the same and more). */
function problem(e: TemplateDraft): { text: string; at: string } | null {
  if (!e.name.trim()) return { text: tr("The template needs a name."), at: "tplName" };
  for (const [i, s] of e.sections.entries()) {
    if (!s.heading.trim() && s.guide.trim()) return { text: tr("Every section needs a title."), at: `tplH${i}` };
    if (s.heading.trim() && !s.each && e.sections.slice(0, i).some((x) => !x.each && same(x.heading, s.heading)))
      return { text: tr("Two sections have the same title."), at: `tplH${i}` };
  }
  return null;
}

async function save(): Promise<void> {
  readTplForm();
  const e = S.tplEdit;
  if (!e) return;
  S.tplLeaving = false;
  S.tplStatus = problem(e);
  if (S.tplStatus) return reshape(`#${S.tplStatus.at}`);
  const r = await B.saveTemplate(e);
  if (S.tplEdit !== e) return;
  if (!r.ok) {
    S.tplStatus = { text: r.error ?? tr("Could not save."), at: "" };
    reshape();
    $(".set-body")?.scrollTo(0, 0);
    return;
  }
  toast(tr("Template “{name}” saved", { name: e.name.trim() }), 2500);
  close();
}

function move(i: number, by: -1 | 1): void {
  readTplForm();
  const s = S.tplEdit?.sections;
  const to = i + by;
  if (!s?.[i] || !s[to]) return;
  [s[i], s[to]] = [s[to], s[i]];
  // The focus follows the section; at the end of the list its button is off, so the other one.
  const up = by < 0 ? to > 0 : to === s.length - 1;
  reshape(`[data-action="${up ? "tplGroupUp" : "tplGroupDown"}"][data-i="${to}"]`);
}

function add(s: Section, field: "heading" | "guide"): void {
  readTplForm();
  const e = S.tplEdit;
  if (!e || e.sections.length >= LIM.sections) return;
  // An empty section left over is filled rather than kept above the new one.
  const at = e.sections.findIndex((x) => !x.heading.trim() && !x.guide.trim());
  const i = at < 0 ? e.sections.length : at;
  e.sections[i] = s;
  reshape(`.tpl-group[data-i="${i}"] [data-tpl="${field}"]`);
}

/** Actions of this pane; false = not one of them. */
export async function tplAct(action: string, el: HTMLElement): Promise<boolean> {
  const id = el.dataset.id ?? "";
  const i = Number(el.dataset.i);
  switch (action) {
    case "tplNew":
      newMenu(el);
      return true;
    case "tplMenu": {
      const x = templates().find((t) => t.id === id);
      if (x) cardMenu(el, x);
      return true;
    }
    case "tplBlank":
      closeMenu();
      open({ id: null, name: "", hint: "", sections: [{ heading: "", guide: "", each: false }], rules: "", other: true });
      return true;
    case "tplCopy":
    case "tplEdit": {
      closeMenu();
      const d = await B.getTemplate(id, action === "tplCopy");
      if (!d) {
        toast(tr("This summary template no longer exists."), 3000);
        return true;
      }
      open(d);
      if (action === "tplCopy") toast(tr("This is a copy: the original stays as it is."), 3000);
      return true;
    }
    case "tplDelete": {
      closeMenu();
      const builtIn = !!templates().find((x) => x.id === id)?.builtIn;
      if (!(await B.deleteTemplate(id))) return true;
      toast(builtIn ? tr("Template restored") : tr("Template deleted"), 2500);
      // Restored from its editor: show the original.
      if (S.tplEdit?.id === id) {
        const d = await B.getTemplate(id, false);
        if (d) open(d);
        else close();
      }
      return true;
    }
    case "tplCancel":
      leaveTpl();
      return true;
    case "tplDiscard":
      close();
      return true;
    case "tplStay":
      readTplForm();
      S.tplLeaving = false;
      reshape('[data-action="tplSave"]');
      return true;
    case "tplGroupAdd":
      add({ heading: "", guide: "", each: false }, "heading");
      return true;
    case "tplIdea": {
      const s = ideas()[i];
      if (s) add(s, "guide");
      return true;
    }
    case "tplGroupDel":
      readTplForm();
      S.tplEdit?.sections.splice(i, 1);
      reshape('[data-action="tplGroupAdd"]');
      return true;
    case "tplGroupUp":
      move(i, -1);
      return true;
    case "tplGroupDown":
      move(i, 1);
      return true;
    case "tplEach": {
      readTplForm();
      const s = S.tplEdit?.sections[i];
      if (s) s.each = !s.each;
      reshape(`[data-action="tplEach"][data-i="${i}"]`);
      return true;
    }
    case "tplOther":
      readTplForm();
      if (S.tplEdit) S.tplEdit.other = !S.tplEdit.other;
      reshape('[data-action="tplOther"]');
      return true;
    case "tplSave":
      await save();
      return true;
  }
  return false;
}
