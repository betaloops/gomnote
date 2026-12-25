/** Onboarding (first launch): language, permissions, name. */
import { $, B, S } from "./state.js";
import { html, setHtml, type Html } from "./html.js";
import { ICON, gb, toast, tr } from "./ui.js";

// ───────────────────────── onboarding (first launch; src/app/onboarding.ts) ─────────────────────────

/** Steps: 0 welcome, 1 permissions, 2 you. */
const OB_STEPS = 3;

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
  S.ob.info = info;
  renderOnboard();
  // macOS has asked before: probing again is silent, so show the real state without a click.
  if (S.ob.step === 1 && info.audio !== "granted" && info.audioAsked && !S.ob.asking) void obProbeAudio();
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
  if (!S.ob) S.ob = { step: 0, info: null, asking: null, browsers: null, dlStarted: false };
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
  if (step === 0) {
    const langOpt = (l: LangPref, label: string) => html`<option value="${l}"${S.st?.language === l ? " selected" : ""}>${label}</option>`;
    return html`<h1>${tr("Welcome to {app}", { app })}</h1>
      <p class="ob-lead">${tr("Records and summarizes your meetings, in Vietnamese mixed with English.")}</p>
      <ul class="ob-points">
        <li>${ICON.check}<span>${tr("Transcript during the meeting, summary right after.")}</span></li>
        <li>${ICON.check}<span>${tr("Recordings and notes stay on your computer.")}</span></li>
        ${
          S.ob?.info?.modelBytes
            ? html`<li>${ICON.check}<span>${tr("The AI models (about {size}) download in the background while you set up.", { size: gb(S.ob.info.modelBytes) })}</span></li>`
            : ""
        }
      </ul>
      <div class="group-card">
        <div class="grow-row"><span class="label">${tr("Interface language")}</span>
          <select class="select" id="obLang" aria-label="${tr("Interface language")}">${langOpt("system", tr("Same as the system"))}${langOpt("vi", "Tiếng Việt")}${langOpt("en", "English")}</select></div>
      </div>`;
  }
  if (step === 1) {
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
        <select class="select" id="obDetect" aria-label="${tr("Detect meetings")}"><option value="off"${md?.enabled ? "" : " selected"}>${tr("Off")}</option><option value="on"${md?.enabled ? " selected" : ""}>${tr("On")}</option></select></div>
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
  const blocked = step === 1 && !obPermsOk();
  const focused = document.activeElement?.id;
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
        <button class="btn primary big" data-action="${last ? "obFinish" : "obNext"}"${blocked ? " disabled" : ""}>${last ? tr("Start using {app}", { app: S.st?.appName ?? "" }) : tr("Continue")}</button></div>
    </div>`,
  );
  box.hidden = false;
  if (focused) $<HTMLElement>(`#${focused}`, box)?.focus();
}

/** Onboarding buttons (data-action "ob…"); true = handled. */
export async function obAct(action: string, el: HTMLElement): Promise<boolean> {
  if (!S.ob && action.startsWith("ob")) return true;
  switch (action) {
    case "obNext":
      if (S.ob!.step === 1 && !obPermsOk()) return true;
      // Leaving the welcome step: start the model downloads (idempotent), they run while permissions are set.
      if (!S.ob!.dlStarted) {
        S.ob!.dlStarted = true;
        void B.ensureModels();
      }
      if (S.ob!.step === OB_STEPS - 1) return finishOnboard().then(() => true);
      obSetStep(S.ob!.step + 1);
      if (S.ob!.step === 1) void obRefresh(); // the permissions may have changed meanwhile
      return true;
    case "obBack":
      obSetStep(S.ob!.step - 1);
      return true;
    case "obSkip":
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
    if (t.id === "obLang") void B.setLanguage(t.value as LangPref); // main reloads the window, back on this step
    if (t.id === "obDetect") {
      void B.setMeetingDetect(t.value === "on").then((m) => {
        if (S.st) S.st.meetingDetect = m;
        renderOnboard();
      });
    }
  });
  document.addEventListener("keydown", (e) => {
    if (!S.ob || e.key !== "Enter") return;
    if ((e.target as HTMLElement).id === "obName") {
      e.preventDefault();
      void finishOnboard();
    }
  });
  // Back from System Settings: the permissions may have changed.
  window.addEventListener("focus", () => {
    if (S.ob?.step === 1) void obRefresh();
  });
}
