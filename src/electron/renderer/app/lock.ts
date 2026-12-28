/**
 * The Pro plan and the features the account cannot use (docs/design/pro.md "The lock"): one button with a lock and one dialog,
 * about the whole plan. Only display: the server refuses anyway. The dialog opens on a click, never on its own.
 */
import { $, S } from "./state.js";
import { EMPTY, html, setHtml, type Html } from "./html.js";
import { ICON, tr } from "./ui.js";

const TEXT: Record<FeatureId, () => { icon: Html; name: string; what: string }> = {
  sync: () => ({
    icon: ICON.sync,
    name: tr("Sync between your computers"),
    what: tr("Transcripts, summaries and “My notes” on every computer you use. Recordings stay on the computer that made them."),
  }),
  llm: () => ({
    icon: ICON.chip,
    name: tr("{app} AI", { app: S.st?.appName ?? "" }),
    what: tr("Speech recognition, proofreading and summaries in the cloud, with no API key to set up and no separate bill."),
  }),
};

export const featureText = (id: FeatureId) => TEXT[id]();

/**
 * One of the project's own models, from its label in a note ("gomnote:max", "hosted:fast"). Older notes name the model the server
 * used then: they say no more than whose service it was.
 */
export const ownModelText = (kind: "text" | "speech", label: string): string =>
  S.st?.ownModels[kind][label.replace(/^[^:]*:/, "")] ?? featureText("llm").name;

export const lockButton = (id: FeatureId, label: string): Html =>
  html`<button class="btn lock-btn" data-action="openLock" data-k="${id}">${ICON.lock}${label}</button>`;

/** The lock at the end of a menu entry whose whole page is a Pro feature the account cannot use. The entry still opens the page. */
export function lockMark(id: FeatureId): Html {
  const state = S.st?.features?.[id];
  if (!state || state === "available") return EMPTY;
  const text =
    state === "expired"
      ? tr("Your access to this feature has ended. Everything on this computer is still here.")
      : tr("This is a Pro feature.");
  return html`<span class="lock-mark" role="img" title="${text}" aria-label="${text}">${ICON.lock}</span>`;
}

/**
 * The plan, told from the features: the server sends no name. Text only: what a feature may do is still asked of
 * `S.st.features` one by one. null = this build has no server.
 */
export function plan(): { state: FeatureState; title: string } | null {
  const all = Object.entries(S.st?.features ?? {}) as [FeatureId, FeatureState][];
  const state = (["available", "expired", "locked"] as const).find((s) => all.some(([, x]) => x === s));
  if (!state) return null;
  const title = state === "available" ? tr("Pro plan") : state === "expired" ? tr("Pro plan has ended") : tr("Free plan");
  return { state, title };
}

/** The plan as a small tag beside the user's name: its name only. */
export function planTag(): Html {
  const p = plan();
  if (!p) return EMPTY;
  const text = p.state === "available" ? tr("Pro") : p.state === "expired" ? tr("Expired") : tr("Free");
  return html`<span class="pro-tag${p.state === "available" ? "" : " off"}" title="${p.title}">${text}</span>`;
}

/** Opens the dialog about the plan as a whole. Nothing to offer with Pro. */
export function planButton(): Html {
  const p = plan();
  if (!p || p.state === "available") return EMPTY;
  return html`<button class="btn primary" data-action="openLock" data-k="pro">${p.state === "expired" ? tr("Renew") : tr("Upgrade")}</button>`;
}

/** About the plan, never one feature alone: `from` = the locked feature that was clicked (named first), "pro" = the plan itself. In the onboarding it only tells: signing in and upgrading come after it, in Settings. */
export function openLockDialog(from: FeatureId | "pro"): void {
  const d = $<HTMLDialogElement>("#lockDialog");
  const features = S.st?.features;
  const state = from === "pro" ? plan()?.state : features?.[from];
  if (!d || !features || !state || state === "available") return;
  S.lockDlg = from;
  const ended = state === "expired";
  const lead =
    from === "pro"
      ? ended
        ? tr("Your Pro plan has ended. Everything on this computer is still here.")
        : tr("Pro adds the features that need our server:")
      : ended
        ? tr("Your access to this feature has ended. Everything on this computer is still here.")
        : tr("{feature} is part of the Pro plan, together with everything else in it:", { feature: featureText(from).name });
  const ids = (Object.keys(features) as FeatureId[]).sort((a, b) => Number(b === from) - Number(a === from));
  setHtml(
    d,
    html`<h2 id="lockTitle">${tr("Pro plan")}</h2>
    <p>${lead}</p>
    <ul class="pro-list">${ids.map((id) => {
      const { icon, name, what } = featureText(id);
      return html`<li>${icon}<span><b>${name}</b><small>${what}</small></span></li>`;
    })}</ul>
    <small>${tr("More Pro features are on the way. Everything that runs on your computer stays free.")}</small>
    ${
      S.ob
        ? html`<small>${tr("You can sign in and upgrade later in Settings → Profile.")}</small><div class="dlg-foot"><button class="btn big primary" data-action="closeLock">${tr("Close")}</button></div>`
        : html`<div class="dlg-foot">${S.st?.account?.state === "signed-in" ? "" : html`<button class="btn big dlg-left" data-action="lockSignIn">${tr("I have an account")}</button>`}
    <button class="btn big" data-action="closeLock">${tr("Not now")}</button>
    <button class="btn big primary" data-action="openUpgrade" data-k="${from}">${ended ? tr("Renew") : tr("Upgrade")}</button></div>`
    }`,
  );
  d.setAttribute("aria-labelledby", "lockTitle");
  if (!d.open) d.showModal();
}

export function closeLockDialog(): void {
  $<HTMLDialogElement>("#lockDialog")?.close();
}

/** The account changed while the dialog is open: closed once what it offers can be used. */
export function lockChanged(): void {
  if (!S.lockDlg) return;
  const state = S.lockDlg === "pro" ? plan()?.state : S.st?.features?.[S.lockDlg];
  if (state === "available") closeLockDialog();
}

/** DOM listeners and setup of this module; app.ts calls it once, in order. */
export function installLockDialog(): void {
  $("#lockDialog")?.addEventListener("close", () => {
    S.lockDlg = null;
  });
}
