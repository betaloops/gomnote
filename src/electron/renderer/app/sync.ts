/**
 * Sync between the user's computers: the pane Settings → Sync (computers and how each is doing, what syncs, recovery code,
 * recently deleted) and the dialog for turning it on and the recovery code (src/app/sync.ts).
 * First computer: what is sent → a recovery code to save. Next ones: the code is asked for.
 */
import { $, B, S } from "./state.js";
import { EMPTY, html, setHtml, type Html } from "./html.js";
import { featureText, lockButton } from "./lock.js";
import { renderFoot } from "./profile-menu.js";
import { renderMain } from "./shell.js";
import { ICON, dayLabel, hhmm, toast, tr } from "./ui.js";

// ───────────────────────── Settings → Sync ─────────────────────────

/** Builds without a server have no sync, and no pane for it. */
export const hasSync = (): boolean => !!S.st?.features?.sync && !!S.st.sync;

const row = (label: string, small: string | Html, control: Html) =>
  html`<div class="grow-row"><span class="label">${label}<small>${small}</small></span>${control}</div>`;

export function viewSync(): Html {
  const feature = S.st?.features?.sync;
  const sync = S.st?.sync;
  if (!feature || !sync) return EMPTY;
  const { name, what } = featureText("sync");
  const on = sync.state === "on" && feature !== "locked";
  const top =
    feature === "locked"
      ? row(name, what, lockButton("sync", tr("Turn on")))
      : feature === "expired"
        ? row(
            name,
            tr("Your access to this feature has ended. Everything on this computer is still here."),
            lockButton("sync", tr("Renew")),
          )
        : on
          ? EMPTY
          : offRow(sync.ended, name, what);
  const rows = [
    ...(on && feature === "available" ? onRows(sync.status) : []),
    // Without Pro too: what is on the server can always be deleted.
    ...(feature !== "locked" && (on || sync.data)
      ? [dataRow(html`<button class="btn" data-action="syncDeleteAll"${S.syncPc.busy ? html` disabled` : ""}>${tr("Delete…")}</button>`)]
      : []),
  ];
  const locked = feature !== "available";
  return html`${top === EMPTY ? "" : html`<div class="group-card">${top}</div>`}${on ? computersCard(sync.status, sync.computers) : ""}${
    locked ? lockedPreview(sync, on, rows.length > 0) : whatSyncs(sync)
  }${
    rows.length ? html`<div class="group-card">${rows}</div>` : ""
  }<div class="note">${ICON.info}<span>${tr("Everything that syncs is encrypted on this computer before it is sent. We cannot read any of it. Your name and “About you and your work” are stored with your account instead, where our server can read them.")}</span></div>`;
}

/**
 * Without access to the feature: the sections it would have, dimmed and out of reach (`inert`: no click, no focus). What still
 * works then (this computer's list, deleting the synced data) is drawn by viewSync as usual, and left out here.
 */
function lockedPreview(sync: SyncView, hasComputers: boolean, hasData: boolean): Html {
  const show = html`<button class="btn" disabled>${tr("Show")}</button>`;
  return html`<div class="sync-locked" inert>
    ${
      hasComputers
        ? ""
        : html`<div class="sec">${tr("Your computers")}</div>
    <div class="group-card"><div class="grow-row"><span class="pc-dot idle" aria-hidden="true"></span><span class="label">${tr("This computer")}<small>${tr("Sync is off on this computer.")}</small></span></div></div>`
    }
    ${whatSyncs(sync)}
    <div class="group-card">${codeRow(show)}${row(tr("Recently deleted"), tr("Deleted meetings can be brought back for 30 days"), show)}${
      hasData ? "" : dataRow(html`<button class="btn" disabled>${tr("Delete…")}</button>`)
    }</div>
  </div>`;
}

const codeRow = (control: Html) =>
  row(tr("Recovery code"), tr("Enter it on another computer to set up sync there. Keep it where only you can read it."), control);
const dataRow = (control: Html) => row(tr("Synced data"), tr("What your computers have synced is on the server, encrypted."), control);

// ───────────────────────── what syncs ─────────────────────────

/** In the pane, and in the dialog before sync is turned on: nothing is sent that the user did not see here. */
function kindRows(kinds: SyncView["kinds"], brief = false): Html[] {
  const toggle = (kind: SyncKind, label: string, small: string) =>
    row(
      label,
      small,
      html`<button class="switch" type="button" role="switch" aria-checked="${kinds[kind]}" aria-label="${label}" data-action="syncKind" data-kind="${kind}"><i aria-hidden="true"></i></button>`,
    );
  return [
    row(
      tr("Meetings"),
      html`${tr("Transcripts, summaries, titles, action items, speaker names and folders")}${brief ? "" : html`. ${tr("To keep one here, choose “Keep only on this computer” in its ⋯ menu.")}`}`,
      html`<span class="value">${tr("Always synced")}</span>`,
    ),
    toggle("mine", tr("My notes"), tr("What you write yourself in each meeting")),
    toggle("terms", tr("Terms"), tr("Your term library and transcription fixes")),
    toggle("templates", tr("Summary templates"), tr("The ones you made or changed")),
    toggle("contacts", tr("Contacts and voices"), tr("Includes voice data, which is biometric. Never audio.")),
    toggle(
      "keys",
      tr("API keys"),
      tr("Your Anthropic, OpenAI and Soniox keys. A key you replace or remove here changes on every computer that syncs them."),
    ),
    html`<div class="grow-row off"><span class="label">${tr("Recordings")}<small>${tr("Audio files stay on the computer that made them")}</small></span><span class="value">${ICON.lock}${tr("Never synced")}</span><button class="switch" type="button" role="switch" aria-checked="false" aria-label="${tr("Recordings")}" disabled><i aria-hidden="true"></i></button></div>`,
  ];
}

function whatSyncs(sync: SyncView): Html {
  return html`<div class="sec">${tr("What syncs")}</div>
    <div class="group-card">${kindRows(sync.kinds)}</div>
    <div class="note">${ICON.info}<span>${tr("The choice is for this computer: what you turn off is neither sent from here nor received here. What was synced before stays on the server until you delete the synced data. AI models and other settings are never synced.")}</span></div>`;
}

export async function setSyncKind(kind: SyncKind): Promise<void> {
  const sync = S.st?.sync;
  if (!sync) return;
  const on = !sync.kinds[kind];
  await B.setSyncKind(kind, on);
  if (S.st?.sync) S.st.sync.kinds = { ...S.st.sync.kinds, [kind]: on };
  renderMain();
  if (S.syncDlg?.step === "intro") renderSync();
  // Drawn again: the keyboard stays where it was.
  const inDialog = S.syncDlg ? "#syncDialog " : "";
  $(`${inDialog}[data-action="syncKind"][data-kind="${kind}"]`)?.focus();
}

function offRow(ended: SyncEnded | null, name: string, what: string): Html {
  if (ended && ended !== "off") {
    const { text, button } = stoppedText(ended);
    return row(name, text, button);
  }
  const text = ended ? tr("Sync is off on this computer. Everything on it is still here.") : what;
  return row(name, text, html`<button class="btn" data-action="openSync">${tr("Turn on")}</button>`);
}

/** Why sync stopped here by itself, and the way to go on. */
function stoppedText(why: SyncStopped): { text: string; button: Html } {
  const enter = html`<button class="btn" data-action="syncStart">${tr("Enter code")}</button>`;
  switch (why) {
    case "removed":
      return {
        text: tr("This computer was removed from the list of your computers. Enter the recovery code to sync here again."),
        button: enter,
      };
    case "restarted":
      return { text: tr("Sync was started over on another computer. Enter its new recovery code to go on here."), button: enter };
    case "deleted":
      return {
        text: tr("The synced data was deleted, so sync is off. Everything on this computer is still here."),
        button: html`<button class="btn" data-action="openSync">${tr("Turn on")}</button>`,
      };
    case "expired":
      return {
        text: tr("Sync has stopped: your access to it has ended. Everything on this computer is still here."),
        button: lockButton("sync", tr("Renew")),
      };
    case "signed-out":
      return {
        text: tr("Sync has stopped: your session has ended. Sign in again to go on."),
        button:
          S.st?.account?.state === "signing-in"
            ? html`<button class="btn" data-action="cancelSignIn">${tr("Cancel")}</button>`
            : html`<button class="btn" data-action="signIn">${tr("Continue with Google")}</button>`,
      };
  }
}

// ───────────────────────── Home and sidebar ─────────────────────────

/** On Home: sync stopped by itself. Until it goes on again or the notice is closed. */
export function syncStoppedBar(): Html {
  const why = S.st?.sync?.stopped;
  if (!why) return EMPTY;
  const { text, button } = stoppedText(why);
  return html`<div class="tpl-note tpl-suggest sync-stopped" role="status">${ICON.unsynced}<span class="grow">${text}</span>${button}<button class="btn icon" data-action="syncDismiss" title="${tr("Close")}" aria-label="${tr("Close")}">${ICON.close}</button></div>`;
}

/** Most passes are over sooner: the line in the sidebar must not flicker with each. */
const BUSY_AFTER_MS = 2000;
/** Of a meeting that stays unsynced although sync works (the mark on it says why). */
const LEFT_OUT: ReadonlySet<SyncMark | null> = new Set<SyncMark>(["too-large", "newer", "unreadable", "broken", "kept"]);

/** Below the profile button, in one row with the version; only while sync is on here. */
export function renderSideSync(): void {
  const el = $<HTMLButtonElement>("#sideSync");
  if (!el) return;
  const sync = S.st?.sync;
  const feature = S.st?.features?.sync;
  el.hidden = sync?.state !== "on" || !feature || feature === "locked";
  if (el.hidden) return;
  const s = sync?.status ?? null;
  const busy = !!s?.progress && Date.now() - S.syncBusyAt >= BUSY_AFTER_MS;
  const now = healthHere(s && !busy ? { ...s, progress: null } : s);
  const out = S.meetings.filter((m) => LEFT_OUT.has(m.sync)).length;
  const except = now.dot === "ok" && out ? tr("Synced, except {n} meetings", { n: out }) : "";
  // The row is narrow: a few words here, the whole of it in the tooltip.
  const text = {
    bad: tr("Not fully synced"),
    idle: tr("Sync is on"),
    busy: tr("Syncing…"),
    ok: except ? tr("Synced, except {n}", { n: out }) : tr("Synced"),
  }[now.dot];
  const icon = now.dot === "bad" ? ICON.unsynced : now.dot === "busy" ? ICON.sync : ICON.cloud;
  el.classList.toggle("warn", now.dot === "bad");
  el.title = now.dot === "idle" ? tr("Open Settings → Sync") : except ? `${except} · ${now.text}` : now.text;
  setHtml(el, html`${icon}<span>${text}</span>`);
}

function onRows(status: SyncStatus | null): Html[] {
  const rows = [codeRow(html`<button class="btn" data-action="showSyncCode">${tr("Show")}</button>`)];
  if (status?.excluded || status?.libraryExcluded)
    rows.push(
      row(
        status.excluded
          ? tr("{n} meetings here belong to another account", { n: status.excluded })
          : tr("The folders, terms and contacts here belong to another account"),
        !status.excluded
          ? tr("They are not synced with this account.")
          : status.libraryExcluded
            ? tr("They are not synced with this one, nor are the folders, terms and contacts here.")
            : tr("They are not synced with this one."),
        html`<button class="btn" data-action="syncOthers">${tr("Sync them too")}</button>`,
      ),
    );
  if (status?.deleted)
    rows.push(
      row(
        tr("Recently deleted"),
        tr("{n} meetings can be brought back", { n: status.deleted }),
        html`<button class="btn" data-action="showDeleted">${tr("Show")}</button>`,
      ),
    );
  return rows;
}

type Health = { dot: "ok" | "busy" | "bad" | "idle"; text: string };

/** This computer: known here at once, also offline. */
function healthHere(s: SyncStatus | null): Health {
  if (s?.progress) return { dot: "busy", text: tr("Syncing {done}/{total}…", s.progress) };
  if (s?.problem) return { dot: "bad", text: s.problem };
  if (s?.syncedAt) return { dot: "ok", text: tr("Synced at {time}", { time: hhmm(s.syncedAt) }) };
  return { dot: "idle", text: tr("This computer is set up") };
}

/** The server notes to the hour when a computer was last there: one whose app is open is never further back than this. */
const RECENT_MS = 2 * 3600_000;
const isRecent = (c: SyncComputer) => Date.now() - Date.parse(c.lastSeen) < RECENT_MS;

function healthOf(c: SyncComputer): Health {
  if (isRecent(c)) return { dot: "ok", text: tr("Synced in the last two hours") };
  return { dot: "idle", text: tr("Last synced: {day}, around {time}", { day: dayLabel(c.lastSeen), time: hhmm(c.lastSeen) }) };
}

function computersCard(status: SyncStatus | null, count: number | null): Html {
  const { list, error, busy } = S.syncPc;
  const off = busy ? html` disabled` : "";
  const pc = (name: Html | string, h: Health, button: Html) =>
    html`<div class="grow-row"><span class="pc-dot ${h.dot}" aria-hidden="true"></span><span class="label">${name}<small${h.dot === "bad" ? html` class="bad"` : ""}>${h.text}</small></span>${button}</div>`;
  const mine = list?.find((c) => c.current)?.name;
  const here = pc(
    mine ? html`${mine} <span class="pc-here">${tr("This computer")}</span>` : tr("This computer"),
    healthHere(status),
    html`<button class="btn" data-action="syncTurnOff"${off}>${tr("Turn off sync")}</button>`,
  );
  const others = list
    ? list
        .filter((c) => !c.current)
        .map((c) =>
          pc(
            c.name ?? tr("Unknown computer"),
            healthOf(c),
            html`<button class="btn" data-action="removeComputer" data-id="${c.id}"${off}>${tr("Remove…")}</button>`,
          ),
        )
    : error || count === 1
      ? ""
      : html`<div class="grow-row" role="status"><span class="label"><small>${tr("One moment…")}</small></span></div>`;
  return html`<div class="sec">${tr("Your computers")}</div>
    <div class="group-card">${here}${others}</div>
    ${error ? html`<div class="note bad">${ICON.info}<span>${tr("Your other computers: {error}", { error })}</span></div>` : ""}
${
  list?.some((c) => !c.current)
    ? html`<div class="note${error ? " note-tight" : ""}">${ICON.info}<span>${tr("A computer you remove keeps what is already on it.")}${S.st?.sync?.kinds.keys ? html` ${tr("That includes API keys: if you lost it, revoke them on the website of each service.")}` : ""}</span></div>`
    : ""
}`;
}

/** What the pane shows besides AppState. */
export const syncPaneKey = (): string => {
  const { list, error, busy } = S.syncPc;
  return JSON.stringify([list, error, busy, list?.map(isRecent)]);
};

/** While the pane is open: how often the list is asked for again (focus, each pass of sync). */
const LIST_EVERY_MS = 60_000;

export async function loadComputers(force = false): Promise<void> {
  if (S.st?.sync?.state !== "on") return;
  if (!force && Date.now() - S.syncPc.at < LIST_EVERY_MS) return;
  S.syncPc.at = Date.now();
  const n = ++S.syncPc.n;
  let r: Awaited<ReturnType<typeof B.syncComputers>>;
  try {
    r = await B.syncComputers();
  } catch (e) {
    r = { computers: [], error: (e as Error).message };
  }
  if (n !== S.syncPc.n) return; // asked again meanwhile, or sync ended here
  // Offline: the list from before stays. No list and no error: sync has ended here, and the state says why.
  if (r.error) S.syncPc.error = r.error;
  else Object.assign(S.syncPc, { list: r.computers.length ? r.computers : null, error: null });
  if (S.route.view === "settings" && S.setPane === "sync") renderMain();
}

/** New state from main. The list belongs to the account that was on: gone with it. */
export function syncChanged(prev: AppState | null): void {
  const [was, now] = [prev?.sync, S.st?.sync];
  if (!now?.status?.progress) S.syncBusyAt = 0;
  else if (!was?.status?.progress) {
    S.syncBusyAt = Date.now();
    setTimeout(renderFoot, BUSY_AFTER_MS); // also when no news comes meanwhile
  }
  if (now?.state !== "on") {
    Object.assign(S.syncPc, { list: null, error: null, n: S.syncPc.n + 1, at: 0 });
    return;
  }
  if (S.route.view !== "settings" || S.setPane !== "sync") return;
  if (was?.state !== "on" || was.computers !== now.computers) void loadComputers(true);
  else if (was.status?.syncedAt !== now.status?.syncedAt) void loadComputers();
}

// ───────────────────────── the dialog ─────────────────────────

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
        main: html`<p>${tr("Choose what is kept the same on every computer you set up. You can change it later in Settings → Sync.")}</p>
        ${S.st?.sync ? html`<div class="group-card">${kindRows(S.st.sync.kinds, true)}</div>` : ""}
        <p>${tr("Everything is encrypted on this computer before it is sent. We cannot read any of it.")}</p>`,
        foot: html`${later(tr("Not now"))}${go("syncStart", tr("Turn on"))}`,
      };
    case "new-code":
      return {
        title: d.replaces ? tr("Save your new recovery code") : tr("Save your recovery code"),
        main: html`<p>${d.replaces ? tr("The old code stops working once you confirm. Computers that are already set up go on syncing and show the new code.") : tr("You need it to set up another computer, or this one again.")}</p>${codeBox(d.code)}
        ${warn(tr("Without this code and without a computer that is set up, nobody can recover what is on the server, not even us."))}
        ${d.cloudFolder ? warn(tr("Your notes or recordings are in {service}. Two services syncing the same files make duplicates: move them to a folder {service} does not sync.", { service: d.cloudFolder })) : ""}
        <label class="sync-check"><input type="checkbox" id="syncSaved"${d.saved ? html` checked` : ""}>${tr("I have saved the code")}</label>`,
        foot: html`${later(tr("Cancel"))}${go("syncConfirm", d.replaces ? tr("Use this code") : tr("Turn on"), !d.saved)}`,
      };
    case "enter-code":
      return {
        title: tr("Enter your recovery code"),
        main: html`<p>${tr("On a computer that is already set up, it is in Settings → Sync → Recovery code.")}</p>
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
        foot: html`<button class="btn big dlg-left" data-action="syncChangeCode"${d.busy ? html` disabled` : ""}>${tr("Make a new code")}</button>${later(tr("Close"))}`,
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
const fresh = {
  busy: false,
  error: null,
  note: "",
  code: "",
  cloudFolder: null,
  replaces: false,
  saved: false,
  typed: "",
  deleted: [],
};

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
  // From the pane's own button there is no dialog yet: the first answer decides which one.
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
  if (r.step === "done") {
    if (d.replaces) toast(tr("The new recovery code is in use"));
    return closeSync();
  }
  if (r.step === "new-code") return openSync("new-code", { code: r.code, cloudFolder: r.cloudFolder, replaces: r.replaces });
  if (r.step === "show") return openSync("show", { code: r.code, error: r.error ?? null });
  if (r.step === "enter-code") return openSync("enter-code", { typed: d.typed, error: r.error ?? null });
  d.error = r.error;
  renderSync();
}

/** The one known here at once; it may have been changed on another computer. */
export async function showSyncCode(): Promise<void> {
  const code = await B.syncCode(false);
  if (!code) return;
  openSync("show", { code });
  const d = S.syncDlg;
  const now = await B.syncCode(true);
  if (!d || S.syncDlg !== d || d.busy) return;
  if (!now) return closeSync(); // sync has ended here: the pane says why
  if (now === d.code) return;
  d.code = now;
  d.note = tr("Changed on another computer");
  renderSync();
}

/** Asks (main does), one at a time; what went wrong is said in a toast. True = done. */
async function ask(run: () => Promise<{ ok: boolean; canceled?: boolean; error?: string }>): Promise<boolean> {
  if (S.syncPc.busy) return false;
  S.syncPc.busy = true;
  renderMain();
  try {
    const r = await run();
    if (!r.ok && !r.canceled) toast(r.error ?? tr("unknown error"), 4000);
    return r.ok;
  } finally {
    S.syncPc.busy = false;
    renderMain();
  }
}

export async function removeComputer(id: string): Promise<void> {
  const name = S.syncPc.list?.find((c) => c.id === id)?.name ?? tr("Unknown computer");
  if (await ask(() => B.syncRemove(id, name))) await loadComputers(true);
}

export async function turnOffSync(): Promise<void> {
  if (await ask(() => B.syncTurnOff())) toast(tr("Sync is off on this computer"));
}

export async function deleteSynced(): Promise<void> {
  if (await ask(() => B.syncDeleteAll())) toast(tr("The synced data was deleted"));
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
