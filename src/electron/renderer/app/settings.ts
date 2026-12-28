/** Settings: preferences (meeting detection, look, language), AI models (ai-models.ts), terms, summary templates, profile (with the account: account.ts), sync (sync.ts). */
import { B, S } from "./state.js";
import type { SetPane, Theme } from "./state.js";
import { EMPTY, html, type Html } from "./html.js";
import { ICON, LOCALE, tr } from "./ui.js";
import { viewAccount } from "./account.js";
import { needsConnecting, viewAiModels } from "./ai-models.js";
import { lockMark } from "./lock.js";
import { hasSync, viewSync } from "./sync.js";
import { viewTerms } from "./terms.js";
import { tplTitle, tplTools, viewTemplates } from "./tpl-edit.js";

// ───────────────────────── settings ─────────────────────────

export function viewSettings(): Html {
  const nav = (p: SetPane, icon: Html, label: string) =>
    html`<button class="nav-item${S.setPane === p ? " on" : ""}" data-action="setPane" data-p="${p}">${icon}<span class="label">${label}</span>${
      p === "terms" && S.st?.termsPending
        ? html`<span class="badge" title="${tr("{n} suggested terms waiting for review", { n: S.st.termsPending })}">${S.st.termsPending}</span>`
        : p === "models" && needsConnecting()
          ? html`<span class="ai-dot" role="img" aria-label="${tr("Needs connecting")}"></span>`
          : p === "sync"
            ? lockMark("sync")
            : ""
    }</button>`;
  return html`<div class="settings">
    <aside class="set-side">
      <div class="side-top drag"></div>
      <nav class="nav">${nav("profile", ICON.user, tr("Profile"))}${nav("prefs", ICON.gear, tr("Preferences"))}${nav("models", ICON.chip, tr("AI models"))}${nav("terms", ICON.tag, tr("Terms"))}${nav("templates", ICON.note, tr("Summary templates"))}${hasSync() ? nav("sync", ICON.sync, tr("Sync")) : ""}</nav>
    </aside>
    <div class="set-main">
      <div class="set-head drag"><button class="back" data-action="back" title="${tr("Back (⌘[)")}" aria-label="${tr("Back")}">${ICON.back}</button><span class="grow">${PANES[S.setPane].title()}</span>${PANES[S.setPane].tools?.() ?? ""}</div>
      <div class="set-body${S.setPane === "templates" ? " tpl" : ""}" data-pane="${S.setPane}">${PANES[S.setPane].body()}</div>
    </div>
  </div>`;
}

const PANES: Record<SetPane, { title: () => string; body: () => Html; tools?: () => Html }> = {
  prefs: { title: () => tr("Preferences"), body: () => prefsPane() },
  models: { title: () => tr("AI models"), body: () => viewAiModels() },
  terms: { title: () => tr("Terms"), body: () => viewTerms() },
  templates: { title: tplTitle, body: viewTemplates, tools: tplTools },
  profile: { title: () => tr("Profile"), body: () => profilePane() },
  sync: { title: () => tr("Sync"), body: () => viewSync() },
};

function prefsPane(): Html {
  const themeOpt = (
    t: Theme,
    cls: string,
    label: string,
  ) => html`<button class="theme ${cls}${S.theme === t ? " on" : ""}" data-action="theme" data-t="${t}" role="radio" aria-checked="${S.theme === t}">
      <span class="frame"><i></i><b></b></span><span class="lbl"><span class="radio"></span>${label}</span></button>`;
  // Language names in their own language: someone who cannot read the current one still finds theirs.
  const langOpt = (l: LangPref, label: string) => html`<option value="${l}"${S.st?.language === l ? " selected" : ""}>${label}</option>`;
  const langOpts = html`${langOpt("system", tr("Same as the system"))}${langOpt("vi", "Tiếng Việt")}${langOpt("en", "English")}`;
  return html`
${meetingDetectSec(true)}
    <div class="group-card lang-card">
      <div class="grow-row"><span class="label">${tr("Interface language")}<small>${tr("Changes the interface text only. The meeting language is set in AI models")}</small></span>
        <select class="select" id="uiLang" aria-label="${tr("Interface language")}">${langOpts}</select></div>
    </div>
    <div class="sec sec-gap">${tr("Appearance")}</div>
    <div class="themes" role="radiogroup" aria-label="${tr("Appearance")}">
      ${themeOpt("system", "sys", tr("System"))}${themeOpt("light", "light", tr("Light"))}${themeOpt("dark", "dark", tr("Dark"))}
    </div>`;
}

/** Cài đặt → Tuỳ chọn: meeting detection (the popup itself is a separate window: prompt.ts). */
function meetingDetectSec(first = false): Html {
  const md = S.st?.meetingDetect;
  if (!md) return EMPTY;
  const hhmm = (t: number) => new Date(t).toLocaleTimeString(LOCALE, { hour: "2-digit", minute: "2-digit" });
  const status = !md.enabled
    ? {
        bad: false,
        text: tr(
          "When on, {app} watches whether Teams, Zoom or Google Meet is using the microphone (it only reads the status: no recording, nothing sent out). Holding the mic for a few seconds counts as a meeting.",
          { app: S.st?.appName ?? "" },
        ),
      }
    : md.error
      ? { bad: true, text: tr("Cannot watch: {error}", { error: md.error }) }
      : !md.holding.length
        ? { bad: false, text: tr("Watching. Teams, Zoom and Google Meet are not using the microphone.") }
        : {
            bad: false,
            text: md.holding
              .map(
                (h) =>
                  `${tr("{app} has been using the microphone since {time}:", { app: h.app, time: hhmm(h.since) })} ${h.confirmed ? tr("in a meeting.") : tr("not long enough yet to count as a meeting.")}`,
              )
              .join(" "),
          };
  return html`
    <div class="sec${first ? "" : " sec-gap"}">${tr("Meeting detection")}</div>
    <div class="group-card">
      <div class="grow-row"><span class="label">${md.web ? tr("Detect Teams, Zoom and Google Meet meetings") : tr("Detect Teams and Zoom meetings")}<small>${tr("A popup in the screen corner asks whether to record, and whether to stop when the meeting ends")}</small></span>
        <button class="switch" type="button" role="switch" aria-checked="${md.enabled || S.webAsking}" aria-label="${tr("Detect meetings")}" data-action="meetingDetect"${S.webAsking ? " disabled" : ""}><i aria-hidden="true"></i></button></div>
    </div>
    <div class="note${status.bad ? " bad" : ""}">${ICON.info}<span>${status.text}</span></div>
    ${md.enabled && md.webPermission && S.webAsking ? html`<div class="note note-tight">${ICON.info}<span>${tr("Asking for permission to read tabs: macOS may show a dialog for each open browser; choose “Allow”.")}</span></div>` : ""}
    ${md.enabled && md.webError ? html`<div class="note note-tight bad">${ICON.info}<span>${md.webError}</span></div>` : ""}
    ${md.enabled && md.web && !md.webError && !S.webAsking ? html`<div class="note note-tight">${ICON.info}<span>${md.webPermission ? tr("Google Meet and Zoom on the web: when a browser uses the microphone, {app} reads the tab addresses to tell whether it is a meeting (nothing is sent anywhere; macOS asks once per browser). Works with Chrome, Edge, Brave, Arc and Safari; not Firefox.", { app: S.st?.appName ?? "" }) : tr("Google Meet and Zoom on the web: when a browser uses the microphone, {app} reads the address of the tab in front of each window to tell whether it is a meeting (nothing is sent anywhere). Works with Chrome, Edge, Brave and Firefox.", { app: S.st?.appName ?? "" })}</span></div>` : ""}`;
}

/** = ABOUT_MAX (domain/prompts/context.ts; the renderer compiles only src/electron). Main checks it again. */
const ABOUT_MAX = 600;

function profilePane(): Html {
  const ps = S.profileStatus;
  const as = S.aboutStatus;
  const signedIn = S.st?.account?.state === "signed-in";
  return html`${viewAccount()}
    <div class="sec">${tr("My name")}</div>
    <div class="group-card">
      <div class="grow-row">
        <input id="profileName" class="input key-input" type="text" maxlength="60" placeholder="${tr("E.g. the name you go by in meetings")}" value="${S.st?.profileName ?? ""}" autocomplete="off" spellcheck="false">
        <button class="btn primary" data-action="saveProfile">${tr("Save")}</button>
      </div>
    </div>
    <div class="note${ps ? ` ${ps.kind}` : ""}">${ICON.info}<span>${
      ps?.text ??
      (signedIn
        ? tr("Shown instead of “Me” in action items, and offered as a choice when filtering items by person. Leave empty to show “Me”.")
        : tr(
            "Shown instead of “Me” in action items, and offered as a choice when filtering items by person. Stored only on this computer. Leave empty to show “Me”.",
          ))
    }</span></div>
    <div class="sec">${tr("About you and your work")}</div>
    <div class="group-card">
      <div class="grow-row about-row">
        <textarea id="profileAbout" class="input about-input" rows="3" maxlength="${ABOUT_MAX}" placeholder="${tr("E.g. what you do and in which field, what your meetings are usually about, the terms you often use.")}" spellcheck="false">${S.st?.profileAbout ?? ""}</textarea>
        <button class="btn primary" data-action="saveAbout">${tr("Save")}</button>
      </div>
    </div>
    <div class="note${as ? ` ${as.kind}` : ""}">${ICON.info}<span>${
      as?.text ??
      (signedIn
        ? tr(
            "Given to the AI with every meeting, so the summary and the proofreading use the words and the point of view of your field. Stored in your account, and sent to the AI provider you chose (not with the local model). Leave empty for no context.",
          )
        : tr(
            "Given to the AI with every meeting, so the summary and the proofreading use the words and the point of view of your field. Sent to the AI provider you chose (stays on this computer with the local model). Leave empty for no context.",
          ))
    }</span></div>`;
}

export async function loadSettings(): Promise<void> {
  S.settings = await B.getSettings();
  S.models = await B.listModels();
}
