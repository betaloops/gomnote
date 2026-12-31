/**
 * Settings → AI models. Two tasks, each the same way: a service, then one of its models (two menus side by side), one line
 * on what was picked, and below it the cards of the cloud services (ai-connect.ts).
 *   1. Speech model: the recording → text, with the meeting's language beside the title.
 *   2. Text model: everything done with that text, with the summary's language beside the title.
 * Then the models on this computer. A pick counts at once. What still has to come (a key, a download) never holds it up:
 * main lets the model on this computer work until then, and the page says so.
 */
import { $, B, S } from "./state.js";
import { EMPTY, html, type Html } from "./html.js";
import { ICON, LOCALE, gb, pct, tr } from "./ui.js";
import { closeMenu, showMenu } from "./actions.js";
import {
  editKey,
  findClaude,
  isConnected,
  keyTyped,
  removeKey,
  serviceCards,
  serviceName,
  submitKey,
  tile,
  toggleCard,
  type CardOwner,
} from "./ai-connect.js";
import { customAct, customCard, customFormOpen, customOf, customReady, openModels, type Task } from "./ai-custom.js";
import { featureText, openLockDialog } from "./lock.js";
import { renderMain } from "./shell.js";

/** "local" = on this computer; "custom" = a service by its address (ai-custom.ts). */
type Service = "cloud" | "local" | "custom" | CardOwner;

/** Services with one price for all their models: the menu does not repeat it on each. */
const FLAT: ReadonlySet<Service> = new Set<Service>(["local", "cloud", "claude-code"]);

/** One line of a model menu, and what the page says about the model in use. */
interface Choice {
  id: string;
  name: string;
  recommended: boolean;
  blurb: string;
  price: string;
  /** On this computer: whether it is here (absent = nothing to download). */
  item?: ModelItem;
}

const MEETING_LANGUAGE: Record<MeetingLanguage, () => string> = {
  vi: () => tr("Vietnamese (with English)"),
  en: () => tr("English"),
};

const SUMMARY_LANGUAGE: Record<SummaryLanguage, { name: () => string; sub: () => string }> = {
  auto: { name: () => tr("Auto"), sub: () => tr("The language spoken most in the meeting") },
  vi: { name: () => tr("Vietnamese"), sub: () => "" },
  en: { name: () => tr("English"), sub: () => "" },
};

export function viewAiModels(): Html {
  const s = S.settings;
  const m = S.models;
  if (!s || !m) return EMPTY;
  return html`${block("asr", s, m)}${block("llm", s, m)}${onThisComputer(s, m)}`;
}

/** A chosen service still has to be connected: the dot beside "AI models" in the settings menu. */
export const needsConnecting = (): boolean => !!S.settings && (S.settings.standIn.asr || S.settings.standIn.llm);

// ───────────────────────── what there is to pick ─────────────────────────

const SPEECH_SERVICE: Record<AsrEngineId, Service> = {
  "whisper-local": "local",
  hosted: "cloud",
  soniox: "soniox",
  "openai-compatible": "custom",
};

/** The project's own models for this task; null in a build without a server. */
const own = (task: Task, s: AiSettings) => s.cloud?.[task === "asr" ? "speech" : "text"] ?? null;
const ownOpen = () => S.st?.features?.llm === "available";

function serviceOf(task: Task, s: AiSettings): Service {
  if (task === "asr") return SPEECH_SERVICE[s.asr.engine];
  return s.provider === "auto" ? "local" : s.provider;
}

function serviceText(task: Task, x: Service, s: AiSettings): { name: string; sub: string } {
  const payPerUse = tr("Cloud · pay per use");
  switch (x) {
    case "cloud":
      return { name: featureText("llm").name, sub: tr("Cloud · part of the Pro plan") };
    case "local":
      return { name: task === "asr" ? "Whisper" : "Qwen", sub: tr("On this computer · free") };
    case "custom":
      return { name: tr("Custom"), sub: customOf(task, s).host || tr("Your own base URL and API key") };
    case "claude-code":
      return { name: serviceName(s, x), sub: tr("Cloud · uses your Claude plan") };
    case "soniox":
    case "anthropic":
    case "openai":
      return { name: serviceName(s, x), sub: payPerUse };
  }
}

/** Whether the service would do the work if it were chosen now: the colour of its tile. For the one in use main knows best (standIn). */
function isReady(task: Task, x: Service, s: AiSettings, m: ModelsView): boolean {
  if (x === serviceOf(task, s) && s.standIn[task]) return false;
  switch (x) {
    case "cloud":
      return ownOpen() && !own(task, s)?.gone;
    case "local":
      return (localItem(task, m)?.state ?? "installed") === "installed"; // no item: a model of the user's own, set in config.json
    case "custom":
      return customReady(task, s);
    default:
      return isConnected(s, x);
  }
}

const usd = (n: number) => `$${n.toLocaleString(LOCALE, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Unknown price: how it is paid, no number. */
const perHour = (from: number | undefined, to = from) =>
  from === undefined || to === undefined
    ? tr("Pay per use")
    : tr("About {cost} per hour of meeting", {
        cost: from === to ? usd(from) : `${usd(from)}–${to.toLocaleString(LOCALE, { minimumFractionDigits: 2 })}`,
      });

function localChoices(task: Task, s: AiSettings, m: ModelsView): Choice[] {
  const kind = task === "asr" ? "whisper" : "llm";
  const notes = task === "asr" ? s.asr.models : s.textModels;
  const all = m.items
    .filter((i) => i.kind === kind)
    .map((i): Choice => {
      const n = notes[i.id];
      const price = i.ramBytes ? tr("Free, needs about {size} of memory", { size: gb(i.ramBytes) }) : tr("Free");
      return { id: i.id, name: i.name, recommended: !!n?.recommended, blurb: n?.blurb ?? "", price, item: i };
    });
  const ref = m[kind];
  // A model set by hand in config.json (a path): shown while it is the choice.
  return all.some((c) => c.id === ref.ref)
    ? all
    : [...all, { id: ref.ref, name: ref.name, recommended: false, blurb: tr("Your own model, set in config.json"), price: tr("Free") }];
}

function choicesOf(task: Task, x: Service, s: AiSettings, m: ModelsView): Choice[] {
  switch (x) {
    case "local":
      return localChoices(task, s, m);
    case "soniox": {
      // One choice for both Soniox models (stt-rt-* while recording, stt-async-* after): only their version, "v6".
      const v = /\bv\d+\b/.exec(s.asr.sonioxModel)?.[0];
      const { from, to } = s.asr.sonioxCost;
      return [
        {
          id: "soniox",
          name: v ? `Soniox ${v}` : "Soniox",
          recommended: false,
          blurb: s.asr.models.soniox?.blurb ?? "",
          price: perHour(from, to),
        },
      ];
    }
    case "custom": {
      const { models, onThisComputer } = customOf(task, s);
      const price = onThisComputer ? tr("Free") : tr("The service sets the price");
      return models.map((id) => ({ id, name: id, recommended: false, blurb: "", price }));
    }
    case "cloud":
      return (own(task, s)?.models ?? []).map((c) => {
        const n = (task === "asr" ? s.asr.models : s.textModels)[c.id];
        return { id: c.id, name: c.name, recommended: !!n?.recommended, blurb: n?.blurb ?? "", price: tr("Part of the Pro plan") };
      });
    case "claude-code":
      return namedChoices(s, s.claudeCode.models, () => tr("Included in your Claude plan"));
    case "anthropic":
    case "openai":
      return namedChoices(s, s.apis[x].models, (id) => perHour(s.apis[x].costPerHour[id]));
  }
}

const namedChoices = (s: AiSettings, ids: string[], price: (id: string) => string): Choice[] =>
  ids.map((id) => {
    const n = s.textModels[id];
    return { id, name: n?.name ?? id, recommended: !!n?.recommended, blurb: n?.blurb ?? "", price: price(id) };
  });

function chosenId(task: Task, x: Service, s: AiSettings, m: ModelsView): string {
  if (x === "local") return task === "asr" ? m.whisper.ref : m.llm.ref;
  if (x === "cloud") return own(task, s)?.model ?? "";
  if (x === "custom") return customOf(task, s).model;
  if (x === "claude-code") return s.claudeCode.model;
  if (x === "anthropic" || x === "openai") return s.apis[x].model;
  return x;
}

// ───────────────────────── one task ─────────────────────────

const HEAD: Record<Task, { icon: Html; title: () => string; sub: () => string }> = {
  asr: { icon: ICON.wave, title: () => tr("Speech model"), sub: () => tr("Listens to the meeting and writes it down.") },
  llm: { icon: ICON.lines, title: () => tr("Text model"), sub: () => tr("Fixes misheard words, writes the summary and the action items.") },
};

/** The button of a menu; it opens in `aiMenu`. */
const pick = (id: string, label: string, value: string, lead: Html | "" = "", title = "") =>
  html`<button class="ai-pick" id="ai-${id}" data-action="aiMenu" data-menu="${id}" aria-haspopup="menu" aria-expanded="false" aria-label="${label}: ${value}"${title ? html` title="${title}"` : ""}>${lead}<span>${value}</span>${ICON.caret}</button>`;

function block(task: Task, s: AiSettings, m: ModelsView): Html {
  const x = serviceOf(task, s);
  const { name } = serviceText(task, x, s);
  const id = chosenId(task, x, s, m);
  const c = choicesOf(task, x, s, m).find((y) => y.id === id);
  const h = HEAD[task];
  const priced = !FLAT.has(x) && x !== "custom";
  const day = new Date(`${s.pricesAsOf}T00:00:00`).toLocaleDateString(LOCALE, { day: "numeric", month: "short", year: "numeric" });
  const estimate = priced ? tr("Estimate from list prices on {date}", { date: day }) : "";
  const error = S.aiError[task];
  return html`<section class="ai-block" aria-label="${h.title()}">
    <div class="ai-head">${h.icon}<div class="grow"><h2>${h.title()}</h2><p>${h.sub()}</p></div>${
      task === "asr"
        ? pick("lang", tr("Meeting language"), MEETING_LANGUAGE[s.asr.language](), "", tr("Applies from the next recording"))
        : pick(
            "written",
            tr("Summary language"),
            tr("Summary: {language}", { language: SUMMARY_LANGUAGE[s.summaryLanguage].name() }),
            "",
            tr("Applies from the next summary"),
          )
    }</div>
    <div class="ai-pair">${pick(`${task}-service`, tr("Service"), name, tile(name, isReady(task, x, s, m)))}<span aria-hidden="true">/</span>${pick(`${task}-model`, tr("Model"), (c?.name ?? id) || tr("Choose a model"))}</div>
    <p class="ai-about">${c?.blurb ? html`<b>${c.blurb}.</b> ` : ""}<span title="${estimate}">${c ? `${c.price}.` : ""}</span></p>
    ${x === "cloud" ? privacy(task) : ""}
    ${customField(task, x)}
    ${standInLine(task, s, m)}${downloads(task, x, s, m)}${problem(task, x, s, m)}
    ${error ? html`<p class="ai-warn" role="alert">${error}</p>` : ""}
    ${serviceCards(s, task === "asr" ? ["soniox"] : ["claude-code", "anthropic", "openai"])}
    ${x === "custom" ? customCard(task, s) : ""}
  </section>`;
}

/** Not end-to-end encrypted, and other companies do the work: said where it is chosen, with the page that names them. */
const privacy = (task: Task): Html =>
  html`<p class="ai-about">${
    task === "asr"
      ? tr("The meeting's audio and terms go through our server to outside AI services. Our server keeps none of it.")
      : tr("The transcript and “My notes” go through our server to outside AI services. Our server keeps none of it.")
  } <button class="link" data-action="openPrivacyPage">${tr("Who gets what")}</button></p>`;

/** "Enter another name…": a model of the service that the menu does not have. Custom has it in its own menu (openModels). */
type Named = ApiProviderId | "claude-code";
const named = (x: Service): x is Named => x === "claude-code" || x === "anthropic" || x === "openai";

function customField(task: Task, x: Service): Html {
  const s = S.settings;
  const model = S.customTrying[task];
  if (model)
    return html`<p class="ai-msg busy" role="status">${
      task === "asr"
        ? tr("Trying {model} with a two-second tone, without your recordings…", { model })
        : tr("Trying {model} with a short question, without your transcript…", { model })
    }</p>`;
  if (!s || !named(x) || !S.customModel) return EMPTY;
  const { name } = s.apis[x === "openai" ? x : "anthropic"];
  return html`<div class="ai-key"><input id="customModel" class="input key-input" type="text" aria-label="${tr("Model name")}" placeholder="${tr("Model name exactly as {name} writes it", { name })}" autocomplete="off" spellcheck="false">
    <button class="btn big primary" data-action="aiCustomSave">${tr("Save")}</button><button class="btn big" data-action="aiCustomCancel">${tr("Cancel")}</button></div>`;
}

const localItem = (task: Task, m: ModelsView) => m.items.find((i) => i.selected && i.kind === (task === "asr" ? "whisper" : "llm"));

const inLine = (i: ModelItem) => i.state === "downloading" || i.state === "queued";

const downloadBtn = (i: ModelItem) =>
  html`<button class="btn big" data-action="downloadModel" data-id="${i.id}">${i.partial ? tr("Resume download") : tr("Download {size}", { size: gb(i.bytes) })}</button>`;

const upgradeBtn = (): Html =>
  html`<button class="btn big" data-action="openLock" data-k="llm">${S.st?.features?.llm === "expired" ? tr("Renew") : tr("Upgrade")}</button>`;

/** The chosen service is not connected yet: what works meanwhile. */
function standInLine(task: Task, s: AiSettings, m: ModelsView): Html {
  if (!s.standIn[task]) return EMPTY;
  const i = localItem(task, m);
  const model = (task === "asr" ? m.whisper : m.llm).name;
  const x = serviceOf(task, s);
  const why =
    x === "claude-code"
      ? tr("No Claude Code yet")
      : x === "custom"
        ? !customOf(task, s).baseUrl
          ? tr("No base URL yet")
          : !customOf(task, s).model
            ? tr("No model chosen yet")
            : tr("No API key yet")
        : x !== "cloud"
          ? tr("No API key yet")
          : ownOpen()
            ? tr("{model} is not available right now", { model: own(task, s)?.models[0]?.name ?? "" })
            : tr("This account has no Pro right now");
  const upgrade = x === "cloud" && !ownOpen() ? upgradeBtn() : "";
  if (!i || i.state === "installed")
    return html`<div class="ai-warn ai-row"><span>${tr("{why}, so {model} on this computer does the work for now.", { why, model })}</span>${upgrade}</div>`;
  // Nothing to connect: the server has no speech recognition (yet).
  if (x === "cloud" && ownOpen())
    return html`<div class="ai-warn ai-row"><span>${tr("{why}, and no model on this computer: notes wait until it is, or until you download {model}.", { why, model })}</span>${inLine(i) ? "" : downloadBtn(i)}</div>`;
  return html`<div class="ai-warn ai-row"><span>${tr("{why}, and no model on this computer: notes wait until you connect it or download {model}.", { why, model })}</span>${upgrade}${inLine(i) ? "" : downloadBtn(i)}</div>`;
}

/** Models on their way for this task: the one that takes over, and the one in use when it is not here yet. */
function downloads(task: Task, x: Service, s: AiSettings, m: ModelsView): Html {
  const wanted = m.items.find((i) => i.id === m.wanted[task === "asr" ? "whisper" : "llm"]);
  const own = x === "local" || s.standIn[task] ? localItem(task, m) : undefined;
  return html`${wanted ? downloadLine(wanted, true) : ""}${own && own !== wanted && own.state !== "installed" && (x === "local" || inLine(own)) ? downloadLine(own, false) : ""}`;
}

/** The models every recording needs have names nobody chose: say what they do. */
const shownName = (i: ModelItem): string =>
  i.id === "silero-vad"
    ? tr("Speech detection model")
    : i.id === "campplus"
      ? tr("Speaker voices model")
      : i.kind === "echo"
        ? tr("Echo removal model")
        : i.name;

function downloadLine(i: ModelItem, takesOver: boolean): Html {
  const cancel = html`<button class="link" data-action="cancelDownload" data-id="${i.id}">${tr("Cancel")}</button>`;
  if (i.state === "downloading" && i.progress)
    return html`<div class="ai-dl"><progress data-model="${i.id}" max="${i.progress.total}" value="${i.progress.done}" aria-label="${shownName(i)}"></progress><span data-model-text="${i.id}" data-over="${takesOver ? "1" : ""}">${downloadText(i, takesOver)}</span>${cancel}</div>`;
  if (inLine(i)) {
    const at = i.retryAt ? new Date(i.retryAt).toLocaleTimeString(LOCALE, { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "";
    return html`<div class="ai-dl"><span>${
      S.models?.paused
        ? tr("{model}: download paused while recording", { model: shownName(i) })
        : at
          ? tr("{model}: no connection, trying again at {time}", { model: shownName(i), time: at })
          : tr("{model}: waiting to download", { model: shownName(i) })
    }</span>${at ? html`<button class="link" data-action="downloadModel" data-id="${i.id}">${tr("Try now")}</button>` : ""}${cancel}</div>`;
  }
  return html`<div class="ai-warn ai-row"><span>${i.error ? `${shownName(i)}: ${i.error}` : tr("{model} is not on this computer yet.", { model: shownName(i) })}</span>${downloadBtn(i)}</div>`;
}

const downloadText = (i: ModelItem, takesOver: boolean): string => {
  const vars = { model: shownName(i), pct: i.progress ? pct(i.progress) : 0 };
  return takesOver
    ? tr("Downloading {model}: {pct}%. It takes over when it is ready", vars)
    : tr("Downloading {model}: {pct}%. It is used as soon as it is ready", vars);
};

/** Why the next notes will have no summary, when nothing above says it. */
function problem(task: Task, x: Service, s: AiSettings, m: ModelsView): Html {
  if (task !== "llm") return EMPTY;
  if (x === "cloud" && s.cloud?.text.gone) {
    const { model, models } = s.cloud.text;
    const name = models.find((c) => c.id === model)?.name ?? model;
    return html`<p class="ai-warn">${tr("{model} is no longer offered, so the next notes will have no summary: choose another model.", { model: name })}</p>`;
  }
  if (s.effective.kind !== "none") return EMPTY;
  const local = localItem("llm", m);
  if ((x === "local" || s.standIn.llm) && local && local.state !== "installed") return EMPTY;
  return html`<div class="ai-warn ai-row"><span>${tr("The next notes will have no summary: {reason}.", { reason: s.effective.label })}</span>${
    x === "cloud" && !ownOpen() ? upgradeBtn() : ""
  }</div>`;
}

// ───────────────────────── the menus ─────────────────────────

function item(
  o: { action: string; task?: Task; v: string; on: boolean; off?: boolean },
  lead: Html | "",
  name: Html | string,
  sub: Html | string,
  end: Html | string = "",
): Html {
  return html`<button class="ai-item" role="menuitemradio" aria-checked="${o.on}" data-action="${o.action}" data-task="${o.task ?? ""}" data-v="${o.v}"${o.off ? " disabled" : ""}>${lead}<span class="grow"><span class="ai-item-name">${name}</span>${sub ? html`<small>${sub}</small>` : ""}</span><span class="ai-item-end${o.on ? " on" : ""}">${o.on ? ICON.check : end}</span></button>`;
}

function serviceItems(task: Task, s: AiSettings, m: ModelsView): Html[] {
  const now = serviceOf(task, s);
  // The project's own service only in a build with a server.
  const first: Service[] = s.cloud ? ["cloud"] : [];
  const list: Service[] =
    task === "asr" ? [...first, "local", "soniox", "custom"] : [...first, "local", "claude-code", "anthropic", "openai", "custom"];
  return list.map((x) => {
    const { name, sub } = serviceText(task, x, s);
    const locked = x === "cloud" && !ownOpen();
    return item(
      { action: "aiService", task, v: x, on: x === now },
      tile(name, isReady(task, x, s, m)),
      name,
      sub,
      locked ? html`${ICON.lock}Pro` : "",
    );
  });
}

function modelItems(task: Task, s: AiSettings, m: ModelsView): Html[] {
  const x = serviceOf(task, s);
  const id = chosenId(task, x, s, m);
  const items = choicesOf(task, x, s, m).map((c) => {
    const i = c.item;
    const end =
      !i || i.state === "installed"
        ? ""
        : inLine(i)
          ? i.progress
            ? `${pct(i.progress)}%`
            : tr("Waiting…")
          : html`${ICON.down}${gb(i.bytes)}`;
    return item(
      { action: "aiModel", task, v: c.id, on: c.id === id },
      "",
      html`${c.name}${c.recommended ? html`<em>${tr("Recommended")}</em>` : ""}`,
      FLAT.has(x) ? c.blurb : html`${c.blurb}${c.blurb ? html`<br>` : ""}${c.price}`,
      end,
    );
  });
  if (named(x)) items.push(html`<hr><button class="ai-item" role="menuitem" data-action="aiCustom">${tr("Enter another name…")}</button>`);
  return items;
}

function openMenu(b: HTMLElement): void {
  const s = S.settings;
  const m = S.models;
  const menu = $("#menu")!;
  const again = !menu.hidden && menu.dataset.for === b.id;
  closeMenu();
  if (!s || !m || again) return;
  const id = b.dataset.menu!;
  // Nothing to choose from before there is an address.
  const [task = "asr", what] = id.split("-") as [Task, string];
  if (what === "model" && serviceOf(task, s) === "custom") {
    if (customFormOpen(task, s)) $(`#customUrl-${task}`)?.focus();
    else openModels(task);
    return;
  }
  const items =
    id === "lang"
      ? s.asr.languages.map((l) => item({ action: "aiLang", v: l, on: l === s.asr.language }, "", MEETING_LANGUAGE[l](), ""))
      : id === "written"
        ? s.summaryLanguages.map((l) => {
            const { name, sub } = SUMMARY_LANGUAGE[l];
            return item({ action: "aiWritten", v: l, on: l === s.summaryLanguage }, "", name(), sub());
          })
        : what === "service"
          ? serviceItems(task, s, m)
          : modelItems(task, s, m);
  menu.dataset.for = b.id;
  showMenu(b, items, { left: what === "service", min: b.offsetWidth });
  b.setAttribute("aria-expanded", "true");
  (menu.querySelector<HTMLElement>('[aria-checked="true"]') ?? menu.querySelector<HTMLElement>("button:not(:disabled)"))?.focus();
}

// ───────────────────────── picking ─────────────────────────

/** A model on this computer: main downloads it first when it is not here. A path set in config.json is only gone back to. */
async function pickLocal(task: Task, id: string): Promise<string | null> {
  const kind = task === "asr" ? "whisper" : "llm";
  if (!S.models?.items.some((i) => i.id === id)) {
    S.settings = task === "asr" ? await B.setAsrEngine("whisper-local") : await B.setProvider("local");
    return null;
  }
  const r = await B.selectModel(kind, id);
  S.models = r.models;
  S.settings = r.settings;
  return r.ok ? null : (r.error ?? tr("Could not save."));
}

async function pickService(task: Task, x: Service): Promise<void> {
  const s = S.settings;
  const m = S.models;
  if (!s || !m) return;
  const now = serviceOf(task, s);
  if (x === "cloud" && !ownOpen()) return openLockDialog("llm");
  // Picking the one in use again: only to say no to a model on its way.
  if (x === now && !m.wanted[task === "asr" ? "whisper" : "llm"]) return;
  let error: string | null = null;
  if (x === "local") error = await pickLocal(task, task === "asr" ? m.whisper.ref : m.llm.ref);
  else if (x === "soniox") S.settings = await B.setAsrEngine("soniox");
  else if (task === "asr") S.settings = await B.setAsrEngine(x === "cloud" ? "hosted" : "openai-compatible");
  else S.settings = await B.setProvider(x);
  delete S.customForm[task];
  // The cards open and close by themselves again: open for the one just chosen while it is not connected.
  if (task === "asr") delete S.aiCards.soniox;
  else S.aiCards = { soniox: S.aiCards.soniox };
  picked(task, error);
}

async function pickModel(task: Task, id: string): Promise<void> {
  const s = S.settings;
  if (!s) return;
  const x = serviceOf(task, s);
  let error: string | null = null;
  if (x === "local") error = await pickLocal(task, id);
  else if (x === "cloud") {
    const r = await B.setCloudModel(task === "asr" ? "speech" : "text", id);
    S.settings = r.settings;
    if (!r.ok) error = r.error ?? tr("Could not save.");
  } else if (named(x)) error = await setNamedModel(x, id);
  else if (x === "custom") error = await tryModel(task, id);
  picked(task, error);
}

/** A name new to the service is tried first, which can take a while. */
async function tryModel(task: Task, id: string): Promise<string | null> {
  delete S.aiError[task];
  if (S.settings && !customOf(task, S.settings).models.includes(id)) S.customTrying[task] = id;
  renderMain();
  try {
    const r = await B.setCustomModel(task === "asr" ? "speech" : "text", id);
    S.settings = r.settings;
    return r.ok ? null : (r.error ?? tr("Could not save."));
  } catch (e) {
    return (e as Error).message;
  } finally {
    delete S.customTrying[task];
  }
}

async function setNamedModel(x: Named, id: string): Promise<string | null> {
  const r = x === "claude-code" ? await B.setClaudeCodeModel(id) : await B.setModel(x, id);
  S.settings = r.settings;
  return r.ok ? null : (r.error ?? tr("Could not save."));
}

function picked(task: Task, error: string | null): void {
  if (task === "llm") S.customModel = false;
  if (error) S.aiError[task] = error;
  else delete S.aiError[task];
  renderMain();
}

/** Actions named "ai…"; false = not one of them. */
export async function aiAct(action: string, el: HTMLElement): Promise<boolean> {
  const k = el.dataset.k as KeyOwner;
  const v = el.dataset.v ?? "";
  const task = el.dataset.task as Task;
  switch (action) {
    case "aiMenu":
      openMenu(el);
      return true;
    case "aiLang":
    case "aiWritten":
    case "aiService":
    case "aiModel": {
      const from = $("#menu")!.dataset.for;
      closeMenu();
      if (action === "aiLang") {
        S.settings = await B.setMeetingLanguage(v as MeetingLanguage);
        renderMain();
      } else if (action === "aiWritten") {
        S.settings = await B.setSummaryLanguage(v as SummaryLanguage);
        renderMain();
      } else if (action === "aiService") await pickService(task, v as Service);
      else await pickModel(task, v);
      if (document.querySelector("dialog[open]")) return true;
      if (action === "aiService" && v === "custom" && S.settings) {
        // What is left to do: the address, or a model.
        if (customFormOpen(task, S.settings)) $(`#customUrl-${task}`)?.focus();
        else if (!customOf(task, S.settings).model) openModels(task);
        return true;
      }
      // Trying a model takes a while: the user may be somewhere else by now.
      const at = document.activeElement;
      if (from && (!at || at === document.body || at.closest("#menu"))) document.getElementById(from)?.focus();
      return true;
    }
    case "aiCustom":
      closeMenu();
      S.customModel = true;
      renderMain();
      $("#customModel")?.focus();
      return true;
    case "aiCustomCancel":
      S.customModel = false;
      renderMain();
      return true;
    case "aiCustomSave": {
      const name = $<HTMLInputElement>("#customModel")?.value.trim();
      const x = S.settings && serviceOf("llm", S.settings);
      if (!name) $("#customModel")?.focus();
      else if (x && named(x)) {
        const error = await setNamedModel(x, name).catch((e: Error) => e.message);
        if (error) {
          S.aiError.llm = error;
          renderMain();
        } else picked("llm", null);
      }
      return true;
    }
    case "aiServerSave":
    case "aiServerEdit":
    case "aiServerCancel":
    case "aiServerRemove":
    case "aiServerShare":
      await customAct(action, task);
      return true;
    case "aiCard":
      await toggleCard(k);
      return true;
    case "aiKeyGo":
      await submitKey(k);
      return true;
    case "aiKeyEdit":
      editKey(k, true);
      return true;
    case "aiKeyKeep":
      editKey(k, false);
      return true;
    case "aiKeyRemove":
      await removeKey(k);
      return true;
    case "aiKeySite":
      void B.openKeySite(k);
      return true;
    case "aiClaudeFind":
      await findClaude();
      return true;
  }
  return false;
}

// ───────────────────────── the models on this computer ─────────────────────────

function onThisComputer(s: AiSettings, m: ModelsView): Html {
  const st = S.modelsStatus;
  const rows = m.items.filter((i) => !i.required && i.state === "installed").map((i) => modelRow(i, s));
  // The small ones every recording needs download by themselves (app/models.ts): only a failure is shown.
  const missing = m.items.filter((i) => i.required && i.state === "missing" && i.error).map((i) => downloadLine(i, false));
  return html`<h2 class="ai-h2">${tr("Models on this computer")}</h2>
    ${missing}
    ${rows.length ? html`<div class="group-card">${rows}</div>` : missing.length ? "" : html`<p class="ai-about ai-none">${tr("None yet.")}</p>`}
    ${st ? html`<p class="ai-msg ${st.kind}" role="status">${st.text}</p>` : ""}
    <p class="ai-foot"><span data-models-disk>${diskText(m)}</span><button class="link" data-action="revealModels" title="${m.dir}">${tr("Open the models folder")}</button></p>`;
}

function modelRow(i: ModelItem, s: AiSettings): Html {
  const task: Task = i.kind === "whisper" ? "asr" : "llm";
  // The local choice cannot be deleted even while a cloud model works (main refuses): it is what stands in.
  const state = !i.selected
    ? html`<button class="btn big" data-action="deleteModel" data-id="${i.id}" data-name="${i.name}" data-size="${gb(i.bytes)}">${tr("Delete")}</button>`
    : serviceOf(task, s) === "local"
      ? html`<span class="ai-using">${ICON.check}${tr("In use")}</span>`
      : html`<span class="value">${s.standIn[task] ? tr("In use for now") : tr("Downloaded")}</span>`;
  return html`<div class="grow-row"><span class="label">${i.name}<small>${gb(i.bytes)}</small></span>${state}</div>`;
}

function diskText(m: ModelsView): string {
  return m.freeBytes === null
    ? tr("{used} used by models", { used: gb(m.usedBytes) })
    : tr("{used} used by models · {free} free on this disk", { used: gb(m.usedBytes), free: gb(m.freeBytes) });
}

// ───────────────────────── updates ─────────────────────────

/** Download progress without rebuilding the pane (main pushes it a few times a second). */
export function patchModelProgress(): void {
  const disk = document.querySelector("[data-models-disk]");
  if (disk && S.models) disk.textContent = diskText(S.models);
  for (const i of S.models?.items ?? []) {
    if (!i.progress) continue;
    const bar = document.querySelector<HTMLProgressElement>(`progress[data-model="${CSS.escape(i.id)}"]`);
    if (bar) bar.value = i.progress.done;
    const text = document.querySelector<HTMLElement>(`[data-model-text="${CSS.escape(i.id)}"]`);
    if (text) text.textContent = downloadText(i, !!text.dataset.over);
  }
}

/** What the pane shows besides the settings, download progress aside (that is patched, not re-rendered). */
export function modelsKey(): string {
  const m = S.models;
  if (!m) return "";
  const items = m.items.map(
    (i) => `${i.id}/${i.state}/${!!i.progress}/${i.selected}/${i.inUse}/${i.partial > 0}/${i.error ?? ""}/${i.retryAt ?? ""}`,
  );
  return JSON.stringify([
    ...[m.whisper.ref, m.llm.ref, m.wanted, items, m.paused, S.modelsStatus, S.customModel, S.customTrying, S.customForm],
    ...[S.aiCards, S.aiError, S.keyEdit, S.keyStatus, S.claudeStatus],
  ]);
}

/** DOM listeners and setup of this module; app.ts calls it once, in order. */
export function installAiModels(): void {
  // Before the listener of actions.ts, which closes the menu on Escape.
  document.addEventListener(
    "keydown",
    (e) => {
      const menu = $("#menu")!;
      if (menu.hidden || !menu.querySelector(".ai-item, #modelSearch")) return;
      if (e.key === "Enter" && !e.isComposing && (e.target as HTMLElement).id === "modelSearch") {
        e.preventDefault();
        if ((e.target as HTMLInputElement).value.trim()) menu.querySelector<HTMLElement>(".ai-item")?.click();
        return;
      }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const all = [...menu.querySelectorAll<HTMLElement>("input, button:not(:disabled)")];
        const at = all.indexOf(document.activeElement as HTMLElement);
        all[(at + (e.key === "ArrowDown" ? 1 : -1) + all.length) % all.length]?.focus();
      } else if (e.key === "Escape" || e.key === "Tab") {
        if (e.key === "Tab") closeMenu();
        document.getElementById(menu.dataset.for ?? "")?.focus();
      }
    },
    true,
  );
  document.addEventListener("input", (e) => {
    if (e.target instanceof HTMLInputElement && e.target.dataset.key) keyTyped(e.target);
  });
  // A pasted key is whole: checked right away.
  document.addEventListener("paste", (e) => {
    const k = e.target instanceof HTMLInputElement ? (e.target.dataset.key as KeyOwner | undefined) : undefined;
    if (k) setTimeout(() => void submitKey(k), 0);
  });
}
