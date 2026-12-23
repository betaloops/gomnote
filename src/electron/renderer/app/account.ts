/** Settings → Account: the optional account on the project's server (src/app/account.ts). Shown only in builds with a server. */
import { S } from "./state.js";
import { EMPTY, html, type Html } from "./html.js";
import { ICON, tr } from "./ui.js";

export function viewAccount(): Html {
  const a = S.st?.account;
  if (!a) return EMPTY;
  const row =
    a.state === "signed-in"
      ? html`<span class="label">${a.name || a.email}${a.name ? html`<small>${a.email}</small>` : ""}</span><button class="btn" data-action="signOut">${tr("Sign out")}</button>`
      : a.state === "signing-in"
        ? html`<span class="label">${tr("Continue in your browser…")}</span><button class="btn" data-action="cancelSignIn">${tr("Cancel")}</button>`
        : html`<span class="label">${tr("Not signed in")}<small>${tr("The first sign-in creates your account")}</small></span><button class="btn primary" data-action="signIn">${tr("Continue with Google")}</button>`;
  return html`
    <div class="group-card"><div class="grow-row">${row}</div></div>
    ${a.error ? html`<div class="note bad">${ICON.info}<span>${a.error}</span></div>` : ""}
    <div class="note${a.error ? " note-tight" : ""}">${ICON.info}<span>${tr("An account is optional: recording, transcripts and summaries work without one. Signing in sends no meeting to the server; it stores only your name, email address and Google account ID.")}</span></div>`;
}
