/**
 * Pro features the account cannot use (docs/design/pro.md "The lock"): one button with a lock and one dialog, given a
 * feature. Only display: the server refuses anyway. The dialog opens on a click, never on its own.
 */
import { $, S } from "./state.js";
import { html, setHtml, type Html } from "./html.js";
import { ICON, tr } from "./ui.js";

const TEXT: Record<FeatureId, () => { name: string; what: string }> = {
  sync: () => ({
    name: tr("Sync between your computers"),
    what: tr("Transcripts, summaries and “My notes” on every computer you use. Recordings stay on the computer that made them."),
  }),
  llm: () => ({
    name: tr("{app} AI", { app: S.st?.appName ?? "" }),
    what: tr("Claude and GPT models for proofreading and summaries, with no API key to set up and no separate bill."),
  }),
};

export const featureText = (id: FeatureId) => TEXT[id]();

export const lockButton = (id: FeatureId, label: string): Html =>
  html`<button class="btn lock-btn" data-action="openLock" data-k="${id}">${ICON.lock}${label}</button>`;

export function openLockDialog(id: FeatureId): void {
  const d = $<HTMLDialogElement>("#lockDialog");
  const state = S.st?.features?.[id];
  if (!d || !state || state === "available") return;
  S.lockDlg = id;
  const { name, what } = featureText(id);
  const ended = state === "expired";
  setHtml(
    d,
    html`<h2 id="lockTitle">${name}</h2>
    <p>${what}</p>
    <p>${ended ? tr("Your access to this feature has ended. Everything on this computer is still here.") : tr("This is a Pro feature.")}</p>
    <div class="dlg-foot">${S.st?.account?.state === "signed-in" ? "" : html`<button class="btn big dlg-left" data-action="lockSignIn">${tr("I have an account")}</button>`}
    <button class="btn big" data-action="closeLock">${tr("Not now")}</button>
    <button class="btn big primary" data-action="openUpgrade" data-k="${id}">${ended ? tr("Renew") : tr("Upgrade")}</button></div>`,
  );
  d.setAttribute("aria-labelledby", "lockTitle");
  if (!d.open) d.showModal();
}

export function closeLockDialog(): void {
  $<HTMLDialogElement>("#lockDialog")?.close();
}

/** The account changed while the dialog is open: closed once the feature can be used. */
export function lockChanged(): void {
  if (S.lockDlg && S.st?.features?.[S.lockDlg] === "available") closeLockDialog();
}

/** DOM listeners and setup of this module; app.ts calls it once, in order. */
export function installLockDialog(): void {
  $("#lockDialog")?.addEventListener("close", () => {
    S.lockDlg = null;
  });
}
