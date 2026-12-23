/**
 * Sync between the user's computers: the row in the account card and the dialog that turns it on (src/app/sync.ts).
 * First computer: what is sent → a recovery code to save. Next ones: the code is asked for.
 */
import { $, B, S } from "./state.js";
import { EMPTY, html, setHtml, type Html } from "./html.js";
import { featureText, lockButton } from "./lock.js";
import { ICON, dayLabel, hhmm, toast, tr } from "./ui.js";

export function viewSync(): Html {
  const feature = S.st?.features?.sync;
  const sync = S.st?.sync;
  if (!feature || !sync) return EMPTY;
  const { name, what } = featureText("sync");
  const row = (small: string, control: Html, bad = false, label = name) =>
    html`<div class="grow-row"><span class="label">${label}<small${bad ? html` class="bad"` : ""}>${small}</small></span>${control}</div>`;
  if (feature === "locked") return row(what, lockButton("sync", tr("Turn on")));
  if (feature === "expired")
    return row(tr("Your access to this feature has ended. Everything on this computer is still here."), lockButton("sync", tr("Renew")));
  if (sync.state === "on")
    return html`${row(statusText(sync.status), html`<button class="btn" data-action="showSyncCode">${tr("Show recovery code")}</button>`, !!sync.status?.problem && !sync.status.progress)}${
      sync.status?.excluded || sync.status?.libraryExcluded
        ? row(
            !sync.status.excluded
              ? tr("They are not synced with this account.")
              : sync.status.libraryExcluded
                ? tr("They are not synced with this one, nor are the folders, terms and contacts here.")
                : tr("They are not synced with this one."),
            html`<button class="btn" data-action="syncOthers">${tr("Sync them too")}</button>`,
            false,
            sync.status.excluded
              ? tr("{n} meetings here belong to another account", { n: sync.status.excluded })
              : tr("The folders, terms and contacts here belong to another account"),
          )
        : ""
    }${
      sync.status?.deleted
        ? row(
            tr("{n} meetings can be brought back", { n: sync.status.deleted }),
            html`<button class="btn" data-action="showDeleted">${tr("Show")}</button>`,
            false,
            tr("Recently deleted"),
          )
        : ""
    }`;
  if (sync.state === "needs-code")
    return row(
      tr("Sync was started over on another computer. Enter its new recovery code to go on here."),
      html`<button class="btn" data-action="syncStart">${tr("Enter code")}</button>`,
    );
  return row(what, html`<button class="btn" data-action="openSync">${tr("Turn on")}</button>`);
}

function statusText(s: SyncStatus | null): string {
  if (s?.progress) return tr("Syncing {done}/{total}…", s.progress);
  if (s?.problem) return s.problem;
  return s?.syncedAt ? tr("Synced at {time}", { time: hhmm(s.syncedAt) }) : tr("This computer is set up");
}

const warn = (text: string | Html) => html`<div class="dlg-warn">${ICON.info}<span>${text}</span></div>`;

/** The code with its two buttons. */
const codeBox = (code: string) => html`
  <div class="sync-code" aria-label="${tr("Recovery code")}">${code}</div>
  <div class="sync-tools"><button class="btn" data-action="copySyncCode">${tr("Copy")}</button><button class="btn" data-action="saveSyncCode">${tr("Save to a file…")}</button><span role="status">${S.syncDlg?.note ?? ""}</span></div>`;

function body(d: NonNullable<typeof S.syncDlg>): { title: string; main: Html; foot: Html } {
  const later = (label: string) => html`<button class="btn big" data-action="closeSync">${label}</button>`;
  const go = (action: string, label: string, off = false) =>
    html`<button class="btn big primary" data-action="${action}"${d.busy || off ? html` disabled` : ""}>${d.busy ? tr("One moment…") : label}</button>`;
  switch (d.step) {
    case "intro":
      return {
        title: tr("Sync between your computers"),
        main: html`<p>${tr("Transcripts, summaries, “My notes”, terms, folders and contacts are kept the same on every computer you set up. Recordings stay on the computer that made them.")}</p>
        <p>${tr("Contacts include their voice data, which is biometric.")}</p>
        <p>${tr("Everything is encrypted on this computer before it is sent. We cannot read any of it.")}</p>`,
        foot: html`${later(tr("Not now"))}${go("syncStart", tr("Turn on"))}`,
      };
    case "new-code":
      return {
        title: tr("Save your recovery code"),
        main: html`<p>${tr("You need it to set up another computer, or this one again.")}</p>${codeBox(d.code)}
        ${warn(tr("Without this code and without a computer that is set up, nobody can recover what is on the server, not even us."))}
        ${d.cloudFolder ? warn(tr("Your notes or recordings are in {service}. Two services syncing the same files make duplicates: move them to a folder {service} does not sync.", { service: d.cloudFolder })) : ""}
        <label class="sync-check"><input type="checkbox" id="syncSaved"${d.saved ? html` checked` : ""}>${tr("I have saved the code")}</label>`,
        foot: html`${later(tr("Cancel"))}${go("syncConfirm", tr("Turn on"), !d.saved)}`,
      };
    case "enter-code":
      return {
        title: tr("Enter your recovery code"),
        main: html`<p>${tr("On a computer that is already set up, it is in Settings → Profile → Show recovery code.")}</p>
        <input id="syncInput" class="input key-input sync-input" aria-label="${tr("Recovery code")}" aria-describedby="syncError" placeholder="XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX" value="${d.typed}" autocomplete="off" autocapitalize="characters" spellcheck="false">`,
        foot: html`<button class="btn big dlg-left" data-action="syncLost">${tr("I lost the code")}</button>${later(tr("Cancel"))}${go("syncEnter", tr("Continue"))}`,
      };
    case "start-over":
      return {
        title: tr("Start over?"),
        main: html`<p>${tr("This deletes everything synced so far from the server and makes a new code. What is on your computers stays.")}</p>
        ${warn(tr("Meetings that are only on the server are lost. Do you still have a computer that is set up? Then look up the code there instead."))}`,
        foot: html`<button class="btn big" data-action="syncBack">${tr("Back")}</button>${go("syncStartOver", tr("Delete and start over"))}`,
      };
    case "show":
      return {
        title: tr("Recovery code"),
        main: html`<p>${tr("Enter it on another computer to set up sync there. Keep it where only you can read it.")}</p>${codeBox(d.code)}`,
        foot: later(tr("Close")),
      };
    case "deleted":
      return {
        title: tr("Recently deleted"),
        main: html`<p>${tr("Notes stay on the server for 30 days. The recording is in the Trash of the computer that had it.")}</p>
        <div class="group-card deleted-list">${d.deleted.map(
          (m) =>
            html`<div class="grow-row"><span class="label">${m.title}<small>${dayLabel(m.createdAt)} · ${hhmm(m.createdAt)}</small></span><button class="btn" data-action="restoreMeeting" data-uid="${m.uid}"${d.busy ? html` disabled` : ""}>${tr("Restore")}</button></div>`,
        )}</div>`,
        foot: later(tr("Close")),
      };
  }
}

export function renderSync(): void {
  const el = $<HTMLDialogElement>("#syncDialog");
  const d = S.syncDlg;
  if (!el || !d) return;
  const { title, main, foot } = body(d);
  setHtml(
    el,
    html`<h2 id="syncTitle">${title}</h2>${main}
    <p id="syncError" class="dlg-error" role="alert"${d.error ? "" : html` hidden`}>${d.error ?? ""}</p>
    <div class="dlg-foot">${foot}</div>`,
  );
  el.setAttribute("aria-labelledby", "syncTitle");
  if (!el.open) el.showModal();
  if (d.step === "enter-code" && !d.busy) $<HTMLInputElement>("#syncInput")?.focus();
}

type Dlg = NonNullable<typeof S.syncDlg>;
const fresh = { busy: false, error: null, note: "", code: "", cloudFolder: null, saved: false, typed: "", deleted: [] };

export function openSync(step: Dlg["step"], o: Partial<Dlg> = {}): void {
  S.syncDlg = { ...fresh, step, ...o };
  renderSync();
}

export function closeSync(): void {
  $<HTMLDialogElement>("#syncDialog")?.close();
}

/** Asks main for the next step; the dialog follows its answer. */
export async function syncStep(run: () => Promise<SyncStep>): Promise<void> {
  if (S.syncDlg?.busy) return;
  // From the row's own button there is no dialog yet: the first answer decides which one.
  if (!S.syncDlg) S.syncDlg = { ...fresh, step: "enter-code" };
  const d = S.syncDlg;
  d.typed = $<HTMLInputElement>("#syncInput")?.value ?? d.typed;
  d.busy = true;
  d.error = null;
  renderSync();
  let r: SyncStep;
  try {
    r = await run();
  } catch (e) {
    r = { step: "failed", error: (e as Error).message };
  }
  if (S.syncDlg !== d) return; // closed meanwhile
  d.busy = false;
  if (r.step === "done") return closeSync();
  if (r.step === "new-code") return openSync("new-code", { code: r.code, cloudFolder: r.cloudFolder });
  if (r.step === "enter-code") return openSync("enter-code", { typed: d.typed, error: r.error ?? null });
  d.error = r.error;
  renderSync();
}

export async function showSyncCode(): Promise<void> {
  const code = await B.syncCode();
  if (code) openSync("show", { code });
}

export async function showDeleted(): Promise<void> {
  const deleted = await B.deletedMeetings();
  if (deleted.length) openSync("deleted", { deleted });
}

export async function restoreDeleted(uid: string): Promise<void> {
  const d = S.syncDlg;
  if (!d || d.busy) return;
  d.busy = true;
  d.error = null;
  renderSync();
  const r = await B.restoreMeeting(uid);
  if (r.ok) toast(tr("The meeting is back"));
  if (S.syncDlg !== d) return; // closed meanwhile
  d.busy = false;
  d.error = r.ok ? null : (r.error ?? tr("unknown error"));
  d.deleted = await B.deletedMeetings();
  if (d.deleted.length) renderSync();
  else closeSync();
}

export function syncNote(text: string): void {
  if (!S.syncDlg) return;
  S.syncDlg.note = text;
  renderSync();
}

/** After signing in with an account that can use it: offered once, not while recording or during the welcome guide. */
export function offerSync(): void {
  const s = S.st;
  if (!s?.sync?.ask || s.recording || s.onboarding || S.syncDlg || document.querySelector("dialog[open]")) return;
  openSync("intro");
  void B.syncAsked();
}

/** DOM listeners and setup of this module; app.ts calls it once, in order. */
export function installSync(): void {
  const el = $<HTMLDialogElement>("#syncDialog");
  // Also Esc. The code does not stay in the page.
  el?.addEventListener("close", () => {
    if (el.open) return;
    S.syncDlg = null;
    setHtml(el, "");
    void B.syncCancel();
  });
  el?.addEventListener("change", (e) => {
    if ((e.target as HTMLElement).id !== "syncSaved" || !S.syncDlg) return;
    S.syncDlg.saved = (e.target as HTMLInputElement).checked;
    renderSync();
    $("#syncSaved")?.focus();
  });
  el?.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || (e.target as HTMLElement).id !== "syncInput" || e.isComposing) return;
    e.preventDefault();
    el.querySelector<HTMLButtonElement>('[data-action="syncEnter"]')?.click();
  });
}
