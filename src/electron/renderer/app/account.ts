/**
 * The account card at the top of Settings → Profile: the optional account on the project's server (src/app/account.ts) and its plan.
 * Only in builds with a server. Signed in, the profile below it is the account's.
 */
import { S } from "./state.js";
import { EMPTY, html, type Html } from "./html.js";
import { featureText, plan, planButton } from "./lock.js";
import { ICON, tr } from "./ui.js";

function planRow(): Html {
  const p = plan();
  if (!p) return EMPTY;
  const sub =
    p.state === "available"
      ? tr("Includes: {features}", { features: p.features.map((id) => featureText(id).name).join(", ") })
      : p.state === "expired"
        ? tr("Everything on this computer is still here")
        : tr("Everything that runs on your computer is free");
  return html`<div class="grow-row"><span class="label">${p.title}<small>${sub}</small></span>${planButton("btn primary")}</div>`;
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
    <div class="group-card"><div class="grow-row">${row}</div>${planRow()}</div>
    ${a.error ? html`<div class="note bad">${ICON.info}<span>${a.error}</span></div>` : ""}
    <div class="note${a.error ? " note-tight" : ""}">${ICON.info}<span>${
      a.state === "signed-in"
        ? tr(
            "The server stores your email address, Google account ID and the profile below. With sync on, also your meetings, encrypted so that only your computers can read them. Signing out keeps everything on this computer.",
          )
        : tr(
            "An account is optional: recording, transcripts and summaries work without one. The server stores your email address, Google account ID and the profile below. Meetings are stored only if you turn on sync, encrypted so that only your computers can read them. If the account already has a profile, it replaces the one below.",
          )
    }</span></div>`;
}
