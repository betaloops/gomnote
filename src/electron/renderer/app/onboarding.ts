/** Onboarding (first launch): language, the AI models, permissions, name. */
import { $, B, S } from "./state.js";
import { html, setHtml, type Html } from "./html.js";
import { ICON, gb, toast, tr } from "./ui.js";
import { featureText } from "./lock.js";

// ───────────────────────── onboarding (first launch; src/app/onboarding.ts) ─────────────────────────

/** Same order as ONBOARDING_STEPS in src/app/onboarding.ts. */
const STEP = { welcome: 0, models: 1, permissions: 2, you: 3 } as const;
const OB_STEPS = 4;

const OB_STEP_KEY = "onboardingStep";

/** The step survives the reload a language change does (sessionStorage = this window only). */
function obSavedStep(): number {
  try {
    const n = Number(sessionStorage.getItem(OB_STEP_KEY));
    return Number.isInteger(n) && n >= 0 && n < OB_STEPS ? n : 0;
  } catch {
    return 0;
  }
}

function obSetStep(n: number): void {
  if (!S.ob) return;
  S.ob.step = Math.max(0, Math.min(OB_STEPS - 1, n));
  try {
    sessionStorage.setItem(OB_STEP_KEY, String(S.ob.step));
  } catch {
    /* ignore */
  }
  renderOnboard();
  $("#onboard .ob-body")?.scrollTo(0, 0);
}

async function obRefresh(): Promise<void> {
  if (!S.ob) return;
  const info = await B.onboardingInfo();
  if (!S.ob) return;
  if (!S.ob.info) {
    S.ob.service = info.models.service;
    S.ob.speech = info.models.speech;
  }
  S.ob.info = info;
  renderOnboard();
  // macOS has asked before: probing again is silent, so show the real state without a click.
  if (S.ob.step === STEP.permissions && info.audio !== "granted" && info.audioAsked && !S.ob.asking) void obProbeAudio();
}

async function obProbeAudio(): Promise<void> {
  if (!S.ob) return;
  S.ob.asking = "audio";
  renderOnboard();
  const a = await B.probeSystemAudio();
  if (!S.ob) return;
  S.ob.asking = null;
  if (S.ob.info) S.ob.info = { ...S.ob.info, audio: a, audioAsked: true };
  renderOnboard();
}

/** Required to go past the permissions step: the two tracks. */
function obPermsOk(): boolean {
  return S.ob?.info?.mic === "granted" && S.ob.info.audio === "granted";
}

export function openOnboard(step?: number): void {
  if (!S.ob)
    S.ob = { step: 0, info: null, asking: null, browsers: null, service: null, speech: null, open: { speech: false, text: false } };
  obSetStep(step ?? obSavedStep());
  void obRefresh();
}

async function finishOnboard(): Promise<void> {
  await obSaveName();
  try {
    sessionStorage.removeItem(OB_STEP_KEY);
  } catch {
    /* ignore */
  }
  S.ob = null;
  renderOnboard();
  await B.finishOnboarding();
}

/** The name typed on the last step, saved on Finish, like Cài đặt → Hồ sơ. */
async function obSaveName(): Promise<void> {
  const v = S.obName;
  if (v === undefined || v.trim() === (S.st?.profileName ?? "")) return;
  const r = await B.setProfileName(v);
  if (!r.ok) toast(r.error ?? tr("Could not save."), 4000);
  else if (S.st) S.st.profileName = r.name;
}

// ───────────────────────── the "models" step ─────────────────────────

/** The text model to set up: the service picked, else what this computer can do. */
const obPlan = (): SetupPlan | null => obService() ?? S.ob?.info?.models.plan ?? null;

/** What the account may do with the project's own models; undefined in a build without a server. */
const ownState = (): FeatureState | undefined => S.st?.features?.llm;

/** The service picked as the text model. */
function obService(): SetupService | null {
  const x = S.ob?.service ?? null;
  return x === "cloud" && !ownState() ? null : x;
}

/** The speech model to set up. The project's own also before Pro, and while the server has none. */
function obSpeech(): SetupSpeech {
  const x = S.ob?.speech ?? "whisper-local";
  return x === "hosted" && !ownState() ? "whisper-local" : x;
}

/** What the button downloads (services need no model here), and disk space missing for it. The small models alone are not worth asking about. */
function obDownload(): { bytes: number; short: number } {
  const m = S.ob?.info?.models;
  if (!m) return { bytes: 0, short: 0 };
  const large = (obSpeech() === "whisper-local" ? m.bytes.speech : 0) + (obPlan() === "all" ? m.bytes.text : 0);
  const bytes = large && m.bytes.base + large;
  return { bytes, short: m.room === null || !bytes ? 0 : Math.max(0, bytes - m.room) };
}

/** Signed in or out, Pro began or ended: what is said about the project's own models. */
export function onboardAccountChanged(): void {
  if (S.ob?.step === STEP.models) void obRefresh();
}

const SERVICES: { id: SetupService; name: string; sub: () => string }[] = [
  { id: "claude-code", name: "Claude", sub: () => tr("Uses your Claude plan, through Claude Code") },
  { id: "anthropic", name: "Anthropic API", sub: () => tr("API key, pay per use") },
  { id: "openai", name: "OpenAI API", sub: () => tr("API key, pay per use") },
];

/** One of the two models, with the name, icon and words of Settings → AI models. */
const obModel = (icon: Html, title: string, sub: string, body: Html): Html =>
  html`<section class="group-card ob-model" aria-label="${title}">
    <div class="ai-head">${icon}<div class="grow"><h2>${title}</h2><p>${sub}</p></div></div>
    ${body}
  </section>`;

const obSize = (bytes: number): string => (bytes ? tr("{size} to download", { size: gb(bytes) }) : tr("Already downloaded"));

/** A model that runs here: nothing to choose, only its size. */
const obHere = (bytes: number): Html =>
  html`<div class="ob-here">${ICON.check}<span class="grow">${tr("On this computer · free")}</span><span class="ob-size">${obSize(bytes)}</span></div>`;

const obLocal = (bytes: number): string => `${tr("On this computer · free")}${bytes ? ` · ${gb(bytes)}` : ""}`;

const obRow = (group: "obSpeech" | "obService", id: string, name: string, sub: string, on: boolean, end: Html | "" = ""): Html =>
  html`<label class="ob-service"><input type="radio" name="${group}" id="${group}-${id || "none"}" value="${id}"${on ? " checked" : ""}><b>${name}</b>${end}<small>${sub}</small></label>`;

/** The project's own models. To be chosen without Pro too; the (i) then opens what Pro is and where to get it. */
function obOwnRow(group: "obSpeech" | "obService", id: "hosted" | "cloud", on: boolean): Html | "" {
  const state = ownState();
  if (!state) return "";
  const { name } = featureText("llm");
  const how = tr("How to use {service}", { service: name });
  const end =
    state === "available"
      ? ""
      : html`<button type="button" class="ob-how" id="${group}-how" data-action="openLock" data-k="llm" title="${how}" aria-label="${how}">${ICON.info}</button>`;
  return obRow(group, id, name, tr("Cloud · part of the Pro plan"), on, end);
}

/** Under the project's own model when it cannot run yet: what to do after the guide, and what happens until then. Nothing to click here. */
function obOwnSteps(until: string, missing = false): Html | "" {
  const state = ownState();
  if (state === "available" && missing)
    return html`<p class="ai-warn ob-own">${tr("{model} is not available right now", { model: featureText("llm").name })}. ${until}</p>`;
  if (!state || state === "available") return "";
  const signedIn = S.st?.account?.state === "signed-in";
  const todo =
    state === "expired"
      ? tr("To use it, renew Pro later in Settings → Profile.")
      : signedIn
        ? tr("To use it, upgrade to Pro later in Settings → Profile.")
        : tr("To use it, sign in and upgrade to Pro later in Settings → Profile.");
  return html`<p class="ai-warn ob-own">${todo} ${until}</p>`;
}

/** The speech model: Whisper on this computer, unless a service is asked for. */
function obSpeechModel(m: ModelsSetup): Html {
  const picked = obSpeech();
  if (picked === "whisper-local" && !S.ob!.open.speech)
    return html`${obHere(m.bytes.speech)}<p class="ob-other"><button class="link" data-action="obSpeechService">${
      ownState() ? tr("Use {service} or Soniox instead", { service: featureText("llm").name }) : tr("Use Soniox instead")
    }</button></p>`;
  const row = (id: SetupSpeech, name: string, sub: string) => obRow("obSpeech", id, name, sub, id === picked);
  return html`<div class="ob-services" role="radiogroup" aria-label="${tr("Speech model")}">${row("whisper-local", "Whisper", obLocal(m.bytes.speech))}${obOwnRow("obSpeech", "hosted", picked === "hosted")}${row("soniox", "Soniox", tr("API key, pay per use"))}</div>
    ${
      picked === "hosted"
        ? html`${obOwnSteps(tr("Until then you can record, and the notes wait."), m.noOwnSpeech)}<p class="ai-about">${tr("The meeting's audio and terms go through our server to outside AI services. Our server keeps none of it.")}</p>`
        : picked === "soniox"
          ? html`<p class="ai-about">${tr("The meeting's audio and terms are sent to this service.")}${
              m.sonioxKey ? "" : ` ${tr("Notes are made once you connect it in Settings → AI models.")}`
            }</p>`
          : ""
    }`;
}

/** The text model: this computer's own when it has the memory, else a service. */
function obTextModel(m: ModelsSetup): Html {
  const picked = obService();
  const fits = m.plan === "all";
  const bytes = m.bytes.text;
  if (fits && !picked && !S.ob!.open.text)
    return html`${obHere(bytes)}<p class="ob-other"><button class="link" data-action="obService">${
      ownState()
        ? tr("Use {service}, Claude or an API key instead", { service: featureText("llm").name })
        : tr("Use Claude or an API key instead")
    }</button></p>`;
  const row = (id: SetupService | "", name: string, sub: string) => obRow("obService", id, name, sub, id === (picked ?? ""));
  const services = SERVICES.map((x) => row(x.id, x.name, x.sub()));
  return html`${
    fits
      ? ""
      : html`<p class="ai-warn">${tr("This computer does not have enough memory to run {model} (about {size} of free RAM), so it needs one of the services below.", { model: m.textModel.name, size: gb(m.textModel.ramBytes) })}</p>`
  }
    <div class="ob-services" role="radiogroup" aria-label="${tr("Text model")}">${
      fits ? row("", "Qwen", obLocal(bytes)) : ""
    }${obOwnRow("obService", "cloud", picked === "cloud")}${services}${fits ? "" : row("", tr("Decide later"), tr("Meetings are transcribed, without a summary"))}</div>
    ${
      picked === "cloud"
        ? html`${obOwnSteps(tr("Until then meetings are transcribed, without a summary."))}<p class="ai-about">${tr("The transcript and “My notes” go through our server to outside AI services. Our server keeps none of it.")}</p>`
        : picked
          ? html`<p class="ai-about">${tr("The transcript and “My notes” are sent to this service. Connect it later in Settings → AI models.")}${
              picked === "claude-code" && !m.claudeFound
                ? ` ${tr("Claude Code is not on this computer yet; that page shows how to install it.")}`
                : ""
            }</p>`
          : ""
    }`;
}

function obModels(): Html {
  const m = S.ob?.info?.models;
  if (!m) return html`<h1>${tr("AI models")}</h1>`;
  if (m.state !== "ask")
    return html`<h1>${tr("AI models")}</h1>
      <p class="ob-lead">${
        m.state === "downloading"
          ? tr("Downloading in the background. You can change them in Settings → AI models.")
          : tr("Already set up. You can change them in Settings → AI models.")
      }</p>`;
  const { bytes, short } = obDownload();
  const speechHere = obSpeech() === "whisper-local";
  const lead = obService()
    ? speechHere
      ? tr("The speech model runs on your computer, the text model in the cloud.")
      : tr("Both run in the cloud.")
    : m.plan === "speech"
      ? tr("The app needs two models to make notes.")
      : speechHere
        ? tr("Both run on your computer: free, and nothing said in your meetings is sent out.")
        : tr("The text model runs on your computer, the speech model in the cloud.");
  return html`<h1>${tr("AI models")}</h1>
    <p class="ob-lead">${lead}</p>
    ${
      short
        ? html`<div class="note bad" role="alert">${ICON.info}<span>${tr("About {size} more free disk space is needed. Free some up, then check again.", { size: gb(short) })}</span></div>`
        : ""
    }
    ${obModel(ICON.wave, tr("Speech model"), tr("Listens to the meeting and writes it down."), obSpeechModel(m))}
    ${obModel(ICON.lines, tr("Text model"), tr("Fixes misheard words, writes the summary and the action items."), obTextModel(m))}
    ${bytes && !short ? html`<div class="note">${ICON.info}<span>${tr("Downloaded once; you can already record meanwhile")}</span></div>` : ""}`;
}

/** The buttons of the "models" step; null = the usual "Continue". */
function obModelsButtons(): Html | null {
  const m = S.ob?.info?.models;
  if (!m) return html`<button class="btn primary big" disabled>${tr("Checking…")}</button>`;
  if (m.state !== "ask") return null;
  const { bytes, short } = obDownload();
  // Whisper is here or not used, and a service (or nothing yet) does the rest.
  if (!bytes) return html`<button class="btn primary big" data-action="obDownload">${tr("Continue")}</button>`;
  return html`<button class="btn big" data-action="obLater">${tr("Later")}</button>
    <button class="btn primary big" data-action="${short ? "obRecheck" : "obDownload"}">${short ? tr("Check again") : tr("Download {size}", { size: gb(bytes) })}</button>`;
}

/** The answer of the "models" step, then the next one. */
async function obSetUp(start: boolean): Promise<void> {
  const text = obPlan();
  S.models = await B.setUpModels(text && { speech: obSpeech(), text }, start);
  if (!S.ob) return;
  obSetStep(STEP.permissions);
  await obRefresh();
}

/** One permission row: mark (tick when granted), what it is for, and its button. */
function obPermRow(o: { title: string; desc: string; state: "ok" | "todo" | "bad" | "opt"; optional?: boolean; action: Html }): Html {
  const mark =
    o.state === "ok"
      ? html`<span class="ob-mark ok">${ICON.check}</span>`
      : html`<span class="ob-mark ${o.state === "bad" ? "bad" : "opt"}">${o.state === "bad" ? "!" : ""}</span>`;
  return html`<div class="ob-perm${o.state === "ok" ? " granted" : ""}">${mark}<span class="grow"><b>${o.title}${o.optional ? html` <small>${tr("(optional)")}</small>` : ""}</b><small>${o.desc}</small></span>${o.action}</div>`;
}

function obPerms(): Html {
  const app = S.st?.appName ?? "";
  const info = S.ob?.info;
  const asking = S.ob?.asking;
  const btn = (action: string, label: string, primary = true, extra: Html | "" = "") =>
    html`<button class="btn${primary ? " primary" : ""}" data-action="${action}"${extra}${asking ? " disabled" : ""}>${label}</button>`;
  const granted = html`<span class="ob-granted">${tr("Allowed")}</span>`;
  const busy = html`<button class="btn" disabled>${tr("Checking…")}</button>`;
  const settingsBtn = (pane: string) => btn("obPrivacy", tr("Open System Settings"), false, html` data-pane="${pane}"`);

  // 1. Microphone ("Tôi").
  const m = info?.mic;
  const micBad = m === "denied" || m === "restricted";
  const mic = obPermRow({
    title: tr("Microphone"),
    desc: micBad ? tr("Turn {app} on in System Settings → Microphone.", { app }) : tr("Your voice."),
    state: m === "granted" ? "ok" : micBad ? "bad" : "todo",
    action: !info || asking === "mic" ? busy : m === "granted" ? granted : micBad ? settingsBtn("mic") : btn("obAskMic", tr("Allow")),
  });

  // 2. System audio ("Họ"): no API; a short loopback probe tells (main: probeSystemAudio).
  const a = info?.audio;
  const audio = obPermRow({
    title: tr("System audio recording"),
    desc:
      a === "denied"
        ? tr("Turn {app} on in System Settings → System Audio Recording Only, then check again.", { app })
        : tr("The other people in the call."),
    state: a === "granted" ? "ok" : a === "denied" ? "bad" : "todo",
    action:
      !info || asking === "audio"
        ? busy
        : a === "granted"
          ? granted
          : a === "denied"
            ? html`${btn("obProbeAudio", tr("Check again"), false)}${settingsBtn("audio")}`
            : btn("obProbeAudio", tr("Allow")),
  });

  // 3. Browser tabs (Automation): only for meetings in a browser; optional.
  let web: Html | "" = "";
  if (S.st?.meetingDetect.enabled && S.st.meetingDetect.web && S.st.meetingDetect.webPermission) {
    const b = S.ob?.browsers;
    const denied = b?.filter((x) => x.denied).map((x) => x.browser) ?? [];
    const allowed = b?.filter((x) => x.ok).map((x) => x.browser) ?? [];
    web = obPermRow({
      title: tr("Browser tabs"),
      optional: true,
      desc: !b
        ? tr("Detects Google Meet in your browser.")
        : denied.length
          ? tr("Not allowed for {browsers}. Turn it on in System Settings → Automation.", { browsers: denied.join(", ") })
          : allowed.length
            ? tr("Allowed for {browsers}.", { browsers: allowed.join(", ") })
            : tr("No browser open. macOS will ask later."),
      state: denied.length ? "bad" : allowed.length ? "ok" : "opt",
      action:
        asking === "browsers"
          ? busy
          : denied.length
            ? settingsBtn("automation")
            : allowed.length
              ? granted
              : btn("obAskBrowsers", b ? tr("Check again") : tr("Allow"), !b),
    });
  }
  return html`<div class="group-card ob-perms">${mic}${audio}${web}</div>`;
}

function obStepHtml(step: number): Html {
  const app = S.st?.appName ?? "";
  if (step === STEP.welcome) {
    const langOpt = (l: LangPref, label: string) => html`<option value="${l}"${S.st?.language === l ? " selected" : ""}>${label}</option>`;
    return html`<h1>${tr("Welcome to {app}", { app })}</h1>
      <p class="ob-lead">${tr("Records and summarizes your meetings, in Vietnamese mixed with English.")}</p>
      <ul class="ob-points">
        <li>${ICON.check}<span>${tr("Transcript during the meeting, summary right after.")}</span></li>
        <li>${ICON.check}<span>${tr("Recordings and notes stay on your computer.")}</span></li>
      </ul>
      <div class="group-card">
        <div class="grow-row"><span class="label">${tr("Interface language")}</span>
          <select class="select" id="obLang" aria-label="${tr("Interface language")}">${langOpt("system", tr("Same as the system"))}${langOpt("vi", "Tiếng Việt")}${langOpt("en", "English")}</select></div>
      </div>`;
  }
  if (step === STEP.models) return obModels();
  if (step === STEP.permissions) {
    return html`<h1>${tr("Permissions")}</h1>
      <p class="ob-lead">${tr("Needed to record both sides of the call.")}</p>
      ${obPerms()}
      <div class="note">${ICON.info}<span>${tr("Wear headphones, and let others know you are recording.")}</span></div>`;
  }
  const md = S.st?.meetingDetect;
  return html`<h1>${tr("Almost done")}</h1>
    <div class="group-card">
      <div class="grow-row"><span class="label">${tr("Your name")}<small>${tr("Replaces “Me” in action items.")}</small></span>
        <input id="obName" class="input key-input plain" type="text" maxlength="60" placeholder="${tr("Optional")}" value="${S.obName ?? S.st?.profileName ?? ""}" autocomplete="off" spellcheck="false"></div>
      <div class="grow-row"><span class="label">${tr("Detect meetings")}<small>${tr("Asks to record when Teams, Zoom or Meet starts.")}</small></span>
        <button class="switch" type="button" role="switch" aria-checked="${!!md?.enabled || S.webAsking}" aria-label="${tr("Detect meetings")}" data-action="obDetect"${S.webAsking ? " disabled" : ""}><i aria-hidden="true"></i></button></div>
    </div>
    <ul class="ob-points">
      <li>${ICON.check}<span>${tr("Press ⌘N or the menu bar icon to record. Stop, and the notes are ready.")}</span></li>
    </ul>`;
}

export function renderOnboard(): void {
  const box = $("#onboard")!;
  if (!S.ob) {
    box.hidden = true;
    setHtml(box, "");
    return;
  }
  const step = S.ob.step;
  const last = step === OB_STEPS - 1;
  // The permissions step lets you on only with both tracks allowed.
  const blocked = step === STEP.permissions && !obPermsOk();
  const buttons = step === STEP.models ? obModelsButtons() : null;
  const focused = document.activeElement?.id;
  const scrolled = $(".ob-body", box)?.scrollTop ?? 0; // a new step starts at the top: obSetStep
  const dots = Array.from(
    { length: OB_STEPS },
    (_, i) => html`<span class="ob-dot${i === step ? " on" : i < step ? " done" : ""}"></span>`,
  );
  setHtml(
    box,
    html`<div class="ob-drag drag"></div>
    <div class="ob-card" role="dialog" aria-modal="true" aria-label="${tr("Welcome guide")}">
      <div class="ob-top"><span class="ob-dots" aria-label="${tr("Step {n} of {total}", { n: step + 1, total: OB_STEPS })}">${dots}</span><span class="grow"></span>
        ${last ? "" : html`<button class="link" data-action="obSkip">${tr("Skip")}</button>`}</div>
      <div class="ob-body">${obStepHtml(step)}</div>
      <div class="ob-foot">${step ? html`<button class="btn big" data-action="obBack">${tr("Back")}</button>` : ""}<span class="grow"></span>
        ${blocked ? html`<span class="ob-need">${tr("Allow both to continue.")}</span>` : ""}
        ${buttons ?? html`<button class="btn primary big" data-action="${last ? "obFinish" : "obNext"}"${blocked ? " disabled" : ""}>${last ? tr("Start using {app}", { app: S.st?.appName ?? "" }) : tr("Continue")}</button>`}</div>
    </div>`,
  );
  box.hidden = false;
  $(".ob-body", box)?.scrollTo(0, scrolled);
  if (focused) $<HTMLElement>(`#${focused}`, box)?.focus({ preventScroll: true });
}

/** Meeting detection on ↔ off (Settings and here). Turning it on waits for the browsers' permission: the switch shows on, disabled. */
export async function toggleMeetingDetect(render: () => void): Promise<void> {
  const on = !S.st?.meetingDetect.enabled;
  S.webAsking = on;
  render();
  try {
    const m = await B.setMeetingDetect(on);
    if (S.st) S.st.meetingDetect = m;
  } finally {
    S.webAsking = false;
    render();
  }
}

/** The project's own model was picked: its steps may be below the fold. */
function showOwnSteps(picked: string): void {
  if (picked !== "obService-cloud" && picked !== "obSpeech-hosted") return;
  $(`#${picked}`)?.closest(".ob-model")?.querySelector(".ob-own")?.scrollIntoView({ block: "nearest" });
}

/** Onboarding buttons (data-action "ob…"); true = handled. */
export async function obAct(action: string, el: HTMLElement): Promise<boolean> {
  if (!S.ob && action.startsWith("ob")) return true;
  switch (action) {
    case "obNext":
      if (S.ob!.step === STEP.permissions && !obPermsOk()) return true;
      if (S.ob!.step === OB_STEPS - 1) return finishOnboard().then(() => true);
      obSetStep(S.ob!.step + 1);
      void obRefresh(); // the permissions, or the free disk space, may have changed meanwhile
      return true;
    case "obBack":
      obSetStep(S.ob!.step - 1);
      void obRefresh();
      return true;
    case "obDownload":
      await obSetUp(true);
      return true;
    case "obLater":
      await obSetUp(false);
      return true;
    case "obRecheck":
      await obRefresh();
      return true;
    case "obSpeechService":
      S.ob!.open.speech = true;
      renderOnboard();
      $("#obSpeech-whisper-local")?.focus();
      return true;
    case "obService":
      S.ob!.open.text = true;
      renderOnboard();
      $("#obService-none")?.focus();
      return true;
    case "obSkip":
      // Skipped before the question about the downloads was answered: only the small models are downloaded, the home page offers the rest.
      if (S.ob!.step <= STEP.models) await B.setUpModels(null, false);
      await finishOnboard();
      return true;
    case "obFinish":
      await finishOnboard();
      return true;
    case "obAskMic": {
      S.ob!.asking = "mic";
      renderOnboard();
      const m = await B.askMic();
      if (!S.ob) return true;
      S.ob.asking = null;
      if (S.ob.info) S.ob.info.mic = m;
      renderOnboard();
      return true;
    }
    case "obProbeAudio":
      await obProbeAudio();
      return true;
    case "obAskBrowsers": {
      S.ob!.asking = "browsers";
      renderOnboard();
      const b = await B.askBrowsers();
      if (!S.ob) return true;
      S.ob.asking = null;
      S.ob.browsers = b;
      renderOnboard();
      return true;
    }
    case "obDetect":
      await toggleMeetingDetect(renderOnboard);
      $('[data-action="obDetect"]')?.focus();
      return true;
    case "obPrivacy":
      await B.openPrivacy(el.dataset.pane === "mic" ? "mic" : el.dataset.pane === "automation" ? "automation" : "audio");
      return true;
  }
  return false;
}

/** DOM listeners and setup of this module; app.ts calls it once, in order. */
export function installOnboarding(): void {
  document.addEventListener("input", (e) => {
    const t = e.target as HTMLInputElement;
    if (t.id === "obName") S.obName = t.value;
  });
  document.addEventListener("change", (e) => {
    const t = e.target as HTMLSelectElement;
    if (!S.ob) return;
    if (t.name === "obService") {
      S.ob.service = (t.value || null) as SetupService | null;
      S.ob.open.text = true;
      renderOnboard();
      showOwnSteps(t.id);
    }
    if (t.name === "obSpeech") {
      S.ob.speech = t.value as SetupSpeech;
      S.ob.open.speech = true;
      renderOnboard();
      showOwnSteps(t.id);
    }
    if (t.id === "obLang") void B.setLanguage(t.value as LangPref); // main reloads the window, back on this step
  });
  document.addEventListener("keydown", (e) => {
    if (!S.ob || e.key !== "Enter") return;
    if ((e.target as HTMLElement).id === "obName") {
      e.preventDefault();
      void finishOnboard();
    }
  });
  // Back from System Settings, or from freeing disk space.
  window.addEventListener("focus", () => {
    if (S.ob?.step === STEP.models || S.ob?.step === STEP.permissions) void obRefresh();
  });
}
