/**
 * The account card at the top of Settings → Profile: the optional account on the project's server (src/app/account.ts).
 * Only in builds with a server. Signed in, the profile below it is the account's.
 */
import { S } from "./state.js";
import { EMPTY, html, type Html } from "./html.js";
import { featureText, lockButton } from "./lock.js";
import { ICON, tr } from "./ui.js";

function syncRow(): Html {
  const state = S.st?.features?.sync;
  if (!state) return EMPTY;
  const { name, what } = featureText("sync");
  return html`<div class="grow-row"><span class="label">${name}<small>${state === "expired" ? tr("Your access to this feature has ended. Everything on this computer is still here.") : what}</small></span>${
    state === "available"
      ? html`<span class="value">${tr("Included in your account")}</span>`
      : lockButton("sync", state === "expired" ? tr("Renew") : tr("Turn on"))
  }</div>`;
}

export function viewAccount(): Html {
  const a = S.st?.account;
  if (!a) return EMPTY;
  const row =
    a.state === "signed-in"
      ? html`<span class="label">${a.email}<small>${a.unsynced ? tr("Changes to your profile are not synced yet. {app} will try again.", { app: S.st?.appName ?? "" }) : tr("Your profile is synced with this account")}</small></span><button class="btn" data-action="signOut">${tr("Sign out")}</button>`
      : a.state === "signing-in"
        ? html`<span class="label">${tr("Continue in your browser…")}</span><button class="btn" data-action="cancelSignIn">${tr("Cancel")}</button>`
        : html`<span class="label">${tr("Not signed in")}<small>${tr("The first sign-in creates your account")}</small></span><button class="btn primary" data-action="signIn">${tr("Continue with Google")}</button>`;
  return html`
    <div class="sec">${tr("Account")}</div>
    <div class="group-card"><div class="grow-row">${row}</div>${syncRow()}</div>
    ${a.error ? html`<div class="note bad">${ICON.info}<span>${a.error}</span></div>` : ""}
    <div class="note${a.error ? " note-tight" : ""}">${ICON.info}<span>${
      a.state === "signed-in"
        ? tr(
            "The server stores only your email address, Google account ID and the profile below, never a meeting. Signing out keeps the profile on this computer.",
          )
        : tr(
            "An account is optional: recording, transcripts and summaries work without one. The server stores only your email address, Google account ID and the profile below, never a meeting. If the account already has a profile, it replaces the one below.",
          )
    }</span></div>`;
}
