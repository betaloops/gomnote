/**
 * Settings → AI models → "Custom", in both tasks: a service the user gives the address of, any with an OpenAI-compatible API
 * (OpenRouter, a server on this computer…). Its card asks for base URL and key, then says which service it is; its models are
 * picked from a menu with a search field. Each task has its own card; choosing
 * Custom for the second one takes over the service of the first (main does that), and the card says that they share it.
 */
import { $, B, S } from "./state.js";
import { html, setHtml, type Html } from "./html.js";
import { ICON, tr } from "./ui.js";
import { tile } from "./ai-connect.js";
import { placeMenu, showMenu } from "./actions.js";
import { fold } from "./search.js";
import { renderMain } from "./shell.js";

export type Task = "asr" | "llm";

const kindOf = (task: Task) => (task === "asr" ? "speech" : "text");
const otherOf = (task: Task): Task => (task === "asr" ? "llm" : "asr");
export const customOf = (task: Task, s: AiSettings) => s.custom[kindOf(task)];

/** Enough to run with: a key is not always needed. */
export const customReady = (task: Task, s: AiSettings): boolean => !!(customOf(task, s).baseUrl && customOf(task, s).model);

/** The form is there until there is an address, and while it is changed. */
export const customFormOpen = (task: Task, s: AiSettings): boolean => !customOf(task, s).baseUrl || !!S.customForm[task];

export function customCard(task: Task, s: AiSettings): Html {
  return html`<div class="ai-card ai-server">${customFormOpen(task, s) ? form(task, s) : connected(task, s)}</div>`;
}

function connected(task: Task, s: AiSettings): Html {
  const c = customOf(task, s);
  return html`<div class="ai-way"><div class="ai-way-body"><b>${tile(c.host, customReady(task, s))}${c.host}<span class="ai-badge">${ICON.check}${tr("Connected")}</span></b>
      <p>${c.baseUrl} · ${c.key ? tr("Key {hint}", { hint: c.key }) : tr("No key")}</p>${c.shared ? html`<p>${sharedText(task)}</p>` : ""}</div>
      <div class="ai-way-acts"><button class="btn big" data-action="aiServerEdit" data-task="${task}">${tr("Change")}</button><button class="btn big" data-action="aiServerRemove" data-task="${task}">${tr("Remove")}</button></div></div>
    <p class="ai-fine">${whatIsSent(task, c)} ${tr("We have not tested how good its models are.")}${
      task === "asr" ? ` ${tr("Models that give no timestamps make the times and the speakers less exact.")}` : ""
    }</p>`;
}

const sharedText = (task: Task): string => (task === "asr" ? tr("Shared with the text model.") : tr("Shared with the speech model."));

function whatIsSent(task: Task, c: { host: string; onThisComputer: boolean }): string {
  if (task === "asr")
    return c.onThisComputer
      ? tr("The meeting's audio and terms go to a server on this computer. What it does with them is up to that server.")
      : tr("The meeting's audio and terms are sent to {name}. A service that resells models passes them on to other companies.", {
          name: c.host,
        });
  return c.onThisComputer
    ? tr("The transcript and “My notes” go to a server on this computer. What it does with them is up to that server.")
    : tr("The transcript and “My notes” are sent to {name}. A service that resells models passes them on to other companies.", {
        name: c.host,
      });
}

function form(task: Task, s: AiSettings): Html {
  const c = customOf(task, s);
  const st = S.customForm[task];
  const off = st?.kind === "busy" ? " disabled" : "";
  // The other task's service, when this one does not have it: one click instead of the address and the key again.
  const there = customOf(otherOf(task), s);
  return html`<div class="ai-way"><div class="ai-way-body">
    <p>${
      task === "asr"
        ? tr("Any service with OpenAI-compatible speech recognition: OpenRouter, Groq, or a Whisper server on this computer.")
        : tr("Any service with an OpenAI-compatible API: OpenRouter, Groq, or Ollama and LM Studio on this computer.")
    }</p>
    <div class="ai-server-form">
      <label for="customUrl-${task}">${tr("Base URL")}</label><input id="customUrl-${task}" data-task="${task}" class="input key-input" type="text" value="${c.baseUrl}" placeholder="https://openrouter.ai/api/v1" autocomplete="off" spellcheck="false"${off}>
      <label for="customKey-${task}">${tr("API key")}</label><input id="customKey-${task}" data-task="${task}" class="input key-input" type="password" placeholder="${c.key ? tr("Leave empty to keep {hint}", { hint: c.key }) : tr("Leave empty if it needs none")}" autocomplete="off" spellcheck="false"${off}>
    </div>
    ${
      c.shared
        ? html`<p>${
            task === "asr"
              ? tr("The text model uses this service too: a new key counts for both, a new address only here.")
              : tr("The speech model uses this service too: a new key counts for both, a new address only here.")
          }</p>`
        : ""
    }
    <p class="ai-msg ${st?.kind ?? ""}" role="status">${st?.text ?? ""}</p>
    <div class="ai-key"><button class="btn big primary" data-action="aiServerSave" data-task="${task}"${off}>${tr("Check and save")}</button>${
      there.baseUrl && !c.shared
        ? html`<button class="btn big" data-action="aiServerShare" data-task="${task}"${off}>${tr("Use {name} here too", { name: there.host })}</button>`
        : ""
    }${c.baseUrl ? html`<button class="btn big" data-action="aiServerCancel" data-task="${task}"${off}>${tr("Cancel")}</button>` : ""}</div></div></div>
    <p class="ai-fine">${tr("The key is encrypted and stays on this computer.")}</p>`;
}

/**
 * The models of the service, hundreds of them at some: a search field, those used before, then all it lists. What is typed can be
 * picked as it is, for a service that has no list or does not list it.
 */
export function openModels(task: Task): void {
  const s = S.settings;
  const b = document.getElementById(`ai-${task}-model`);
  if (!s || !b || S.customTrying[task]) return;
  const place = { min: b.offsetWidth };
  $("#menu")!.dataset.for = b.id;
  showMenu(
    b,
    [
      html`<div class="ai-find"><input id="modelSearch" data-task="${task}" class="input" type="text" aria-label="${tr("Search or type a model name")}" placeholder="${tr("Search or type a model name")}" autocomplete="off" spellcheck="false"><div id="modelList"></div></div>`,
    ],
    place,
  );
  b.setAttribute("aria-expanded", "true");
  let names: string[] | null = null;
  const field = $<HTMLInputElement>("#modelSearch")!;
  const list = $("#modelList")!;
  const draw = () => setHtml(list, modelList(task, customOf(task, s), names, field.value.trim()));
  field.addEventListener("input", () => {
    draw();
    $("#menu")!.scrollTop = 0;
  });
  draw();
  field.focus();
  S.customOffered[task] ??= B.customModels(kindOf(task)).catch(() => []);
  void S.customOffered[task].then((all) => {
    if (!all.length) delete S.customOffered[task]; // none, or out of reach: asked again next time
    names = all;
    if (!field.isConnected || $("#menu")!.hidden) return;
    draw();
    placeMenu(b, place);
    // As tall as it is now while the search shortens the list: it stays where it is.
    list.style.minHeight = `${Math.min(list.offsetHeight, $("#menu")!.clientHeight - field.offsetHeight - 14)}px`;
  });
}

/** `names`: null = not here yet. */
function modelList(task: Task, c: { host: string; model: string; models: string[] }, names: string[] | null, typed: string): Html {
  const words = fold(typed).split(/\s+/);
  const match = (n: string) => words.every((w) => fold(n).includes(w));
  const row = (n: string, label = n) =>
    html`<button class="ai-item" role="menuitemradio" aria-checked="${n === c.model}" data-action="aiModel" data-task="${task}" data-v="${n}"><span class="grow">${label}</span>${n === c.model ? html`<span class="ai-item-end on">${ICON.check}</span>` : ""}</button>`;
  const used = c.models.filter(match);
  const others = (names ?? []).filter((n) => !c.models.includes(n) && match(n));
  // As main takes them (normalizeModelId): two words are a search, not a name.
  const free = /^[\w.:/@-]{1,100}$/.test(typed) && !c.models.includes(typed) && !names?.includes(typed);
  return html`${used.length ? html`<div class="menu-head">${tr("Used before")}</div>${used.map((n) => row(n))}` : ""}
    ${others.length ? html`<div class="menu-head">${c.host} · ${others.length}</div>${others.map((n) => row(n))}` : ""}
    ${free ? row(typed, tr("Use “{name}”", { name: typed })) : ""}
    ${
      names === null
        ? html`<p class="menu-note">${tr("Asking the service…")}</p>`
        : !names.length && !typed
          ? html`<p class="menu-note">${tr("{name} gave no list of models. Type the name exactly as it writes it.", { name: c.host })}</p>`
          : !used.length && !others.length && !free
            ? html`<p class="menu-note">${tr("No model matches “{q}”.", { q: typed })}</p>`
            : ""
    }`;
}

async function connect(task: Task, o: { baseUrl: string; key: string }): Promise<void> {
  if (S.customForm[task]?.kind === "busy") return;
  if (!o.baseUrl) return $(`#customUrl-${task}`)?.focus();
  S.customForm[task] = { kind: "busy", text: tr("Asking the service…") };
  renderMain();
  try {
    const r = await B.connectCustom(kindOf(task), o);
    S.settings = r.settings;
    if (r.ok) {
      delete S.customForm[task];
      delete S.aiError[task];
      S.customOffered = {};
    } else S.customForm[task] = { kind: "bad", text: r.error ?? tr("Could not save.") };
  } catch (e) {
    S.customForm[task] = { kind: "bad", text: (e as Error).message };
  }
  renderMain();
  if (S.customForm[task]) $(`#customUrl-${task}`)?.focus();
  else if (S.settings && !customOf(task, S.settings).model) openModels(task);
}

async function remove(task: Task): Promise<void> {
  const c = S.settings && customOf(task, S.settings);
  if (!c) return;
  const ask = !c.shared
    ? tr("Remove {name} and its key from this computer?", { name: c.host })
    : task === "asr"
      ? tr("Remove {name} from the speech model? The text model keeps it.", { name: c.host })
      : tr("Remove {name} from the text model? The speech model keeps it.", { name: c.host });
  if (!confirm(ask)) return;
  const r = await B.removeCustom(kindOf(task));
  S.settings = r.settings;
  delete S.customOffered[task];
  if (r.ok) delete S.aiError[task];
  else S.aiError[task] = r.error ?? tr("Could not save.");
  renderMain();
}

/** Actions named "aiServer…". */
export async function customAct(action: string, task: Task): Promise<void> {
  const typed = (id: string) => $<HTMLInputElement>(`#${id}-${task}`)?.value.trim() ?? "";
  if (action === "aiServerSave") return connect(task, { baseUrl: typed("customUrl"), key: typed("customKey") });
  if (action === "aiServerShare") return connect(task, { baseUrl: S.settings ? customOf(otherOf(task), S.settings).baseUrl : "", key: "" });
  if (action === "aiServerRemove") return remove(task);
  if (action === "aiServerEdit") S.customForm[task] = { kind: "ok", text: "" };
  else delete S.customForm[task];
  renderMain();
  $(`#customUrl-${task}`)?.focus();
}
