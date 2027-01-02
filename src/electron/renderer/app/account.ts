/**
 * The account card at the top of Settings → Profile: the optional account on the project's server (src/app/account.ts) and its plan.
 * Only in builds with a server. Signed in, the profile below it is the account's.
 */
import { $, B, S } from "./state.js";
import { EMPTY, html, setHtml, type Html } from "./html.js";
import { plan, planButton, proDay, proList } from "./lock.js";
import { ICON, tr } from "./ui.js";

function planRow(): Html {
  const p = plan();
  if (!p) return EMPTY;
  const day = p.state === "available" ? proDay() : null;
  return html`<div class="grow-row"><span class="label">${p.title}${day ? html`<small>${tr("Until {date}", { date: day })}</small>` : ""}</span>${planButton()}</div>`;
}

export function viewAccount(): Html {
  const a = S.st?.account;
  if (!a) return EMPTY;
  const row =
    a.state === "signed-in"
      ? html`<span class="label">${a.email}<small>${a.unsynced ? tr("Changes to your profile are not synced yet. {app} will try again.", { app: S.st?.appName ?? "" }) : tr("Your profile is synced with this account")}</small></span><button class="btn" data-action="signOut">${tr("Sign out")}</button>`
      : a.state === "signing-in"
        ? html`<span class="label">${tr("Continue in your browser…")}</span><button class="btn" data-action="cancelSignIn">${tr("Cancel")}</button>`
        : html`<span class="label">${tr("Not signed in")}<small>${tr("The first sign-in creates your account")}</small></span><button class="btn primary" data-action="signIn">${tr("Sign in")}</button>`;
  return html`
    <div class="sec">${tr("Account")}</div>
    <div class="group-card"><div class="grow-row">${row}</div>${planRow()}</div>
    ${a.error ? html`<div class="note bad">${ICON.info}<span>${a.error}</span></div>` : ""}
    <div class="note${a.error ? " note-tight" : ""}">${ICON.info}<span>${
      a.state === "signed-in"
        ? tr(
            "The server stores your email address, the ID of your Google or Microsoft account and the profile below. With sync on, also your meetings, encrypted so that only your computers can read them. Signing out keeps everything on this computer.",
          )
        : tr(
            "An account is optional: recording, transcripts and summaries work without one. The server stores your email address, the ID of your Google or Microsoft account and the profile below. Meetings are stored only if you turn on sync, encrypted so that only your computers can read them. If the account already has a profile, it replaces the one below.",
          )
    }</span></div>`;
}

/**
 * Over the whole window while the browser is asked who it is; main makes the window small meanwhile (AppWindow.corner, same
 * condition). Not while recording: the way to stop has to stay in sight, so the row above shows it instead.
 */
export function renderSigningIn(): void {
  const box = $("#signing")!;
  const on = S.st?.account?.state === "signing-in" && !S.st.recording && !S.st.busy;
  if (on === !box.hidden) return;
  box.hidden = !on;
  $("#app")!.inert = on;
  setHtml(
    $("#signingText")!,
    on
      ? html`<h1 id="signingTitle">${tr("Sign in to your account")}</h1><p>${tr("Choose how to sign in in your browser, then come back here.")}</p><button class="link" data-action="signIn">${tr("Open the browser again")}</button>`
      : EMPTY,
  );
  setHtml($("#signingTop")!, on ? html`<button class="btn" data-action="cancelSignIn">${ICON.back}${tr("Back")}</button>` : EMPTY);
}

/**
 * After a sign-in, once: whose account it is and what it may use, above all when Pro to try started by itself. Later when a meeting is
 * being recorded. With an account that can sync, the offer to turn it on (sync.ts) is part of this dialog, so that there is only one.
 */
export function greetSignedIn(): void {
  const a = S.st?.account;
  if (a?.state !== "signed-in" || !a.greet || S.st?.recording || S.st?.busy || S.st?.onboarding || document.querySelector("dialog[open]"))
    return;
  const d = $<HTMLDialogElement>("#greetDialog")!;
  const { trialDays } = a.greet;
  const pro = plan()?.state;
  const day = proDay();
  const sync = !!S.st?.sync?.ask;
  const who = html`<b>${a.email}</b>`;
  const text = trialDays
    ? html`<p>${who}</p><p>${tr("You can use everything in Pro until {date}. No card needed: you are not charged, and Pro simply stops after that.", { date: day ?? "" })}</p>`
    : html`<p>${who}</p><p>${
        pro === "available"
          ? day
            ? tr("You have the Pro plan until {date}.", { date: day })
            : tr("You have the Pro plan.")
          : pro === "expired"
            ? tr("Your Pro plan has ended. Everything on this computer is still here.")
            : tr("You are on the free plan. Everything that runs on your computer stays free.")
      }</p>`;
  setHtml(
    d,
    html`<span class="signing-logo"><svg viewBox="100 100 824 824" aria-hidden="true"><use href="#appIcon"/></svg></span>
    <h2 id="greetTitle">${trialDays ? tr("Your {days}-day Pro trial has started", { days: trialDays }) : tr("You are signed in")}</h2>
    ${text}
    ${pro === "available" ? proList() : ""}
    <div class="dlg-foot"><button class="btn big primary" data-action="closeGreet" autofocus>${tr("Got it")}</button>${
      sync ? html`<button class="btn big" data-action="greetSync">${tr("Turn on sync…")}</button>` : ""
    }</div>`,
  );
  d.showModal();
  if (sync) void B.syncAsked();
  void B.greeted();
}

export function closeGreet(): void {
  $<HTMLDialogElement>("#greetDialog")?.close();
}
