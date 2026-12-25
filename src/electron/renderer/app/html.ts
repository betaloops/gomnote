/**
 * Markup for the app window. Views build it with the `html` tag, never with plain strings:
 *
 *     html`<span title="${tr("Speakers")}">${name}</span>`
 *
 * Every value put into an `html` template is escaped (text and quoted attribute values alike), except
 * `Html` values, which are markup already built the same way. So text from a file, an LLM, the user or
 * main cannot become markup by mistake: forgetting to escape is no longer possible, only choosing not to
 * (`trusted`, for markup made by code here: icons, the summary's mini markdown). Markup reaches the page
 * only through `setHtml` / `replaceHtml` (test/electron/renderer-modules.test.ts checks). The CSP blocks inline
 * scripts and styles as a second line of defence.
 */

const ENTITIES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

/** Text → HTML text or attribute value (quotes escaped too). For code that builds markup by hand (markdown.ts). */
export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ENTITIES[c]!);

/** Markup that is safe to insert as is. Only `html`, `trusted` and `joinHtml` make one. */
export class Html {
  readonly #s: string;
  constructor(s: string, key: typeof KEY) {
    if (key !== KEY) throw new Error("Html is made by html`…` or trusted()");
    this.#s = s;
  }
  toString(): string {
    return this.#s;
  }
}
const KEY = Symbol("html");

/** What a template accepts: text and numbers (escaped), booleans ("true"/"false"), markup, nothing (null/undefined), or lists of these. */
export type HtmlValue = Html | string | number | boolean | null | undefined | readonly HtmlValue[];

function part(v: HtmlValue): string {
  if (v instanceof Html) return v.toString();
  if (Array.isArray(v)) return v.map(part).join("");
  if (v === null || v === undefined) return "";
  return esc(String(v)); // booleans as "true"/"false": aria-checked="${on}"
}

export function html(strings: TemplateStringsArray, ...values: HtmlValue[]): Html {
  let s = strings[0]!;
  for (let i = 0; i < values.length; i++) s += part(values[i]!) + strings[i + 1]!;
  return new Html(s, KEY);
}

/** Markup built by code in this window that escaped its own text (icons, markdown.ts). Never text from outside. */
export const trusted = (markup: string) => new Html(markup, KEY);

/** Items with a separator, both escaped unless markup. */
export const joinHtml = (items: readonly HtmlValue[], sep: HtmlValue) => trusted(items.map(part).join(part(sep)));

export const EMPTY = trusted("");

/** Set an element's content; "" empties it. */
export function setHtml(el: Element, markup: Html | ""): void {
  el.innerHTML = markup.toString();
}

/** At the cursor of the field being typed in, as if typed: the browser can undo it. */
export function typeHtml(markup: Html): void {
  document.execCommand("insertHTML", false, markup.toString());
}

/** Replace the element itself (outerHTML). */
export function replaceHtml(el: Element, markup: Html): void {
  el.outerHTML = markup.toString();
}
