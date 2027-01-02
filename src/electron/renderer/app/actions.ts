/** Data loading, navigation, and every user action (clicks, keys, inputs). */
import { $, B, MAC, S, applyTheme, cmdKey, pref } from "./state.js";
import type { Route, SetPane, Tab, Theme } from "./state.js";
import { html, setHtml, type HtmlValue } from "./html.js";
import {
  ICON,
  dayLabel,
  folderOf,
  folderTemplate,
  folders,
  hhmm,
  selFolder,
  statusOf,
  templateIcon,
  templateName,
  templateOf,
  templates,
  toast,
  tr,
} from "./ui.js";
import { closeGreet } from "./account.js";
import { dropDraft, renderMain, renderSidebar } from "./shell.js";
import { startNew } from "./home.js";
import {
  cmpTargets,
  flushNotes,
  keepItem,
  loadCompare,
  patchTopTitle,
  recordingAway,
  requestStop,
  stepDiff,
  stopPlaying,
  summaryShown,
  tellNotesFocus,
  toggleSample,
  versionLabel,
} from "./meeting.js";
import {
  RATES,
  closePlayer,
  ensurePlayer,
  glide,
  isPlayingNow,
  markHeard,
  patchPlayer,
  pausePlayer,
  playPlayer,
  playerTime,
  seekPlayer,
  wordTimeAt,
} from "./player.js";
import { indexAt } from "./passage.js";
import { closePeek, pinPeek, playPeek, silence } from "./peek.js";
import { flipTodo, hidesTx, renderTx, todoIndex, todoText, transcriptText } from "./transcript.js";
import { askAction } from "./line-ask.js";
import { lineAction, settleLine } from "./line-edit.js";
import { noteAction } from "./notes-edit.js";
import { liveTermAct, pickAbout } from "./live.js";
import { loadSettings } from "./settings.js";
import { aiAct } from "./ai-models.js";
import { closeLockDialog, openLockDialog } from "./lock.js";
import { closeFeedback, openFeedback, sendFeedback, setFeedbackKind } from "./feedback.js";
import { closePdfDialog, exportPdf, openPdfDialog } from "./pdf-dialog.js";
import {
  closeSync,
  deleteSynced,
  loadComputers,
  openSync,
  setSyncKind,
  removeComputer,
  restoreDeleted,
  showDeleted,
  showSyncCode,
  syncNote,
  syncStep,
  turnOffSync,
} from "./sync.js";
import { obAct, toggleMeetingDetect } from "./onboarding.js";
import { toggleProfileMenu } from "./profile-menu.js";
import { addTermFrom, filterTerms, loadTerms, termsAct } from "./terms.js";
import { leaveTpl, tplAct, tplTyped } from "./tpl-edit.js";
import { contactKey, filterContacts, loadContacts, playContact, resetContactField, saveContactField } from "./contacts.js";

// ───────────────────────── data loading ─────────────────────────

export async function loadMeetings(): Promise<void> {
  // Saved voices: the contact count in the sidebar.
  [S.meetings, S.voices] = await Promise.all([B.listMeetings(), B.listVoices()]);
  renderSidebar();
}

export async function loadDetail(): Promise<void> {
  if (S.route.view === "settings") await loadSettings();
  if (S.route.view === "settings" && S.setPane === "terms") await loadTerms();
  if (S.route.view === "settings" && S.setPane === "sync") void loadComputers();
  if (S.route.view === "contacts") await loadContacts();
  if (S.route.view !== "meeting") {
    S.detail = null;
    return;
  }
  const id = S.route.id;
  const rev = S.notesRev;
  const lines = S.summaryRev;
  const d = await B.getMeeting(id);
  if (d?.speakers.length) S.voices = await B.listVoices();
  if (d && S.notes?.id === id && S.notesRev !== rev) d.myNotes = S.notes.saved; // read before that save
  if (d && S.detail?.id === id && S.summaryRev !== lines) d.summary = S.detail.summary; // the same, for a line of the summary
  if (S.route.view === "meeting" && S.route.id === id) S.detail = d;
  if (!d) S.route = { view: "home" };
}

export async function go(r: Route, o: { tab?: Tab } = {}): Promise<void> {
  const changed = JSON.stringify(r) !== JSON.stringify(S.route);
  if (changed && (r.view === "settings" || r.view === "meeting")) S.before = S.route;
  S.route = r;
  if (changed) {
    void flushNotes();
    closePeek();
    S.txFor = null;
    stopPlaying(); // a voice sample: its stop button is on the page being left
    if (r.view !== "meeting" || r.id !== S.player?.id) closePlayer();
    // Until loadDetail resolves, state pushes re-render: never draw (or act on) the previous meeting under this route.
    if (r.view !== "meeting" || S.detail?.id !== r.id) S.detail = null;
    S.tab = o.tab ?? "summary";
    S.keyStatus = {};
    S.keyEdit = {};
    S.customModel = false;
    S.customForm = {};
    S.customOffered = {};
    S.aiCards = {};
    S.aiError = {};
    S.claudeStatus = null;
    S.modelsStatus = null;
    S.txQuery = null;
    S.activeAt = null;
    S.profileStatus = null;
    S.aboutStatus = null;
    if (r.view === "meeting") S.todoWho = "";
    S.txCmp = null;
  } else if (o.tab) S.tab = o.tab;
  closeMenu();
  await loadDetail();
  renderSidebar();
  renderMain(true);
}

// ───────────────────────── actions ─────────────────────────

export function closeMenu(): void {
  $("#menu")!.hidden = true;
  for (const b of document.querySelectorAll('#profileBtn, .ai-pick[aria-expanded="true"]')) b.setAttribute("aria-expanded", "false");
}

/** Below the anchor, right edges lined up (`left`: left edges), at least `min` px wide; `above`: over it, left edges lined up (the profile button). */
export function showMenu(anchor: HTMLElement, items: HtmlValue[], o: { above?: boolean; left?: boolean; min?: number } = {}): void {
  const m = $("#menu")!;
  setHtml(m, html`${items}`);
  m.hidden = false;
  placeMenu(anchor, o);
}

/** Again when what is in it has grown (a list that came later). */
export function placeMenu(anchor: HTMLElement, o: { above?: boolean; left?: boolean; min?: number } = {}): void {
  const m = $("#menu")!;
  m.style.minWidth = o.min ? `${o.min}px` : "";
  $("#profileBtn")!.setAttribute("aria-expanded", String(anchor.id === "profileBtn"));
  const r = anchor.getBoundingClientRect();
  if (o.above) {
    m.style.top = "auto";
    m.style.bottom = `${window.innerHeight - r.top + 6}px`;
    m.style.maxHeight = `${r.top - 14}px`;
    m.style.left = `${r.left}px`;
    return;
  }
  // Near the bottom of the window (the last lines of a summary) it opens upwards. A long menu (the templates) scrolls
  // instead of running past the edge.
  m.style.maxHeight = "none";
  const below = window.innerHeight - r.bottom - 14;
  const up = m.offsetHeight > below && r.top - 14 > below;
  m.style.top = up ? "auto" : `${r.bottom + 6}px`;
  m.style.bottom = up ? `${window.innerHeight - r.top + 6}px` : "auto";
  m.style.maxHeight = `${Math.max(160, up ? r.top - 14 : below)}px`;
  m.style.left = `${Math.max(8, Math.min(window.innerWidth - m.offsetWidth - 8, o.left ? r.left : r.right - m.offsetWidth))}px`;
}

function moreMenu(anchor: HTMLElement, d: MeetingDetail): void {
  const s = statusOf(d);
  const keep = keepItem(d);
  if (s === "recording") {
    showMenu(anchor, [keep ?? ""]);
    return;
  }
  const busy = s === "processing" || s === "queued";
  const away = recordingAway(d);
  const copy = [
    d.summary ? html`<button data-action="copySummary">${tr("Copy summary")}</button>` : "",
    d.segments.length ? html`<button data-action="copyTranscript">${tr("Copy transcript")}</button>` : "",
  ].filter((x) => x !== "");
  // Making the notes again is in the menu of the first tab (docMenu).
  const create = !busy && !d.notePath;
  showMenu(anchor, [
    create ? html`<button data-action="process">${tr("Create notes")}</button>` : "",
    copy.length ? html`${create ? html`<hr>` : ""}${copy}` : "",
    html`${create || copy.length ? html`<hr>` : ""}<button data-action="moveMenu">${tr("Move to folder…")}</button>`,
    keep ?? "",
    html`<hr><button data-action="reveal">${tr("Show in folder")}</button>`,
    away && !d.run ? "" : html`<button data-action="openLog">${tr("View processing log")}</button>`,
    s === "processing" ? "" : html`<hr><button class="danger" data-action="trash">${tr("Move to Trash…")}</button>`,
  ]);
}

export function folderMenu(anchor: HTMLElement, d: MeetingDetail): void {
  const item = (id: string, f: Folder | null) =>
    html`<button data-action="moveTo" data-folder="${id}" role="menuitemradio" aria-checked="${(d.folder ?? "") === id}"><span class="grow">${f?.name ?? tr("Unfiled")}</span>${(folderOf(d)?.id ?? "") === id ? ICON.check : ""}</button>`;
  showMenu(anchor, [
    html`<div class="menu-head">${tr("Move to folder")}</div>`,
    ...folders().map((f) => item(f.id, f)),
    folders().length
      ? html`<hr>`
      : html`<div class="menu-note">${tr("No folders yet. Create one in the sidebar (the + next to “Folders”).")}</div>`,
    item("", null),
  ]);
}

/** One menu entry per template: name, what it is for, a check on `current`. */
function templateItems(action: string, current: string): HtmlValue[] {
  return templates().map(
    (x) =>
      html`<button class="tpl-item" data-action="${action}" data-template="${x.id}" role="menuitemradio" aria-checked="${x.id === current}"><span class="grow"><span class="tpl-name">${x.name}</span><span class="tpl-hint">${x.hint}</span></span>${x.id === current ? ICON.check : ""}</button>`,
  );
}

/** Last item of the template menus: Cài đặt → Mẫu tóm tắt. */
const manageTemplates = () => html`<button data-action="manageTemplates">${tr("Manage templates…")}</button>`;

/** The version a template already has: by the model of the one shown if there is one, else the newest. -1 = none. */
function versionWith(d: MeetingDetail, template: string): number {
  const has = d.summaries.flatMap((v, i) => (v.hasSummary && v.template === template ? [i] : []));
  if (has.includes(d.activeSummary)) return d.activeSummary;
  const model = d.summaries[d.activeSummary]?.llmModel;
  return has.findLast((i) => d.summaries[i]!.llmModel === model) ?? has.at(-1) ?? -1;
}

/** `now` first, then the templates that fit this meeting (else the first of the list), then "general". */
function shortList(d: MeetingDetail, now: string): { list: string[]; fits: boolean } {
  const known = templates().map((x) => x.id);
  const fit = d.fitting.filter((x) => known.includes(x));
  const near = (fit.length ? fit : known.filter((x) => x !== "general")).filter((x) => x !== now).slice(0, 3);
  return { list: [...new Set([now, ...near, "general"])], fits: fit.length > 0 };
}

/** "Several people share this mic", in the menus that make the notes. Only where the recording is. */
const sharedMicItem = (d: MeetingDetail): HtmlValue =>
  d.audio.includes("me")
    ? html`<button data-action="sharedMic" role="menuitemcheckbox" aria-checked="${d.sharedMic}" title="${tr("Tells apart the voices on your mic, for people in the same room.")}">${ICON.user}<span class="grow">${tr("Several people share this mic")}</span>${d.sharedMic ? ICON.check : ""}</button>`
    : "";

/** Beside "Create notes" of a stopped meeting: a template makes the notes with it right away. The button alone takes the checked one. */
function createMenu(anchor: HTMLElement, d: MeetingDetail): void {
  const now = d.autoTemplate ?? templateOf(d);
  const { list, fits } = shortList(d, now);
  const item = (x: string) =>
    html`<button data-action="process" data-template="${x}" role="menuitemradio" aria-checked="${x === now}" title="${templates().find((t) => t.id === x)?.hint ?? ""}">${templateIcon(x)}<span class="grow">${templateName(x)}</span>${x === now ? ICON.check : ""}</button>`;
  showMenu(
    anchor,
    [
      html`<div class="doc-menu"><div class="menu-head">${fits ? tr("Templates that fit this meeting") : tr("Create notes with template")}</div>${list.map(item)}
        <hr><button data-action="createMenuAll">${ICON.grid}<span class="grow">${tr("All templates…")}</span></button>
        ${sharedMicItem(d)}</div>`,
    ],
    { min: 240 },
  );
}

/**
 * The menu of the first tab: what it shows (the user's notes, the summary), the templates that fit this meeting, and
 * making the notes again. A template that has a summary already shows it; another one makes it (main asks first).
 */
function docMenu(anchor: HTMLElement, d: MeetingDetail): void {
  const v = summaryShown(d);
  const now = v?.template ?? templateOf(d);
  const known = templates().map((x) => x.id);
  const { list, fits } = shortList(d, now);
  const away = recordingAway(d);
  const notes = !!(S.notes?.id === d.id ? S.notes.text : d.myNotes).trim();
  const show = (tab: Tab, icon: HtmlValue, name: string, end: HtmlValue) =>
    html`<button data-action="tab" data-tab="${tab}" role="menuitemradio" aria-checked="${S.tab === tab}">${icon}<span class="grow">${name}</span>${end}${S.tab === tab ? ICON.check : ""}</button>`;
  const template = (x: string) => {
    const on = !!v && x === now;
    const made = !on && versionWith(d, x) >= 0;
    return html`<button data-action="useTemplate" data-template="${x}" role="menuitemradio" aria-checked="${on}" title="${templates().find((t) => t.id === x)?.hint ?? ""}">${templateIcon(x)}<span class="grow">${templateName(x, v?.templateName)}</span>${made ? html`<span class="menu-n">${tr("Already made")}</span>` : ""}${on ? ICON.check : ""}</button>`;
  };
  showMenu(
    anchor,
    [
      html`<div class="doc-menu">
        ${show("notes", ICON.note, tr("My notes"), notes ? html`<span class="dot" title="${tr("With notes")}"></span>` : "")}
        ${show("summary", ICON.sparkle, tr("AI summary"), "")}
        <hr><div class="menu-head">${fits ? tr("Templates that fit this meeting") : tr("Summary template")}</div>
        ${list.map(template)}
        <button data-action="resummarizeMenu">${ICON.grid}<span class="grow">${tr("All templates…")}</span></button>
        <button data-action="newTemplate">${ICON.plus}<span class="grow">${tr("New template")}</span></button>
        <hr><button data-action="resummarize" data-template="${known.includes(now) ? now : ""}">${ICON.redo}<span class="grow">${tr("Summarize again")}</span></button>
        <button data-action="processMenu"${away ? html` disabled` : ""}>${ICON.wave}<span class="grow">${tr("Recreate notes")}…</span></button>
        ${sharedMicItem(d)}
        ${away ? html`<div class="menu-note">${tr("The recording is on {computer}.", { computer: away })}</div>` : ""}
      </div>`,
    ],
    { left: true, min: 280 },
  );
}

/**
 * "All templates…" / "Recreate notes…" of that menu: pick the template first (the meeting's is checked). Main asks to
 * confirm and only then makes it the meeting's own.
 */
function rerunMenu(anchor: HTMLElement, d: MeetingDetail, action: "useTemplate" | "process"): void {
  showMenu(
    anchor,
    [
      html`<div class="menu-head">${action === "useTemplate" ? tr("All templates") : d.notePath ? tr("Recreate notes with template") : tr("Create notes with template")}</div>`,
      ...templateItems(action, summaryShown(d)?.template ?? d.autoTemplate ?? templateOf(d)),
      html`<hr>`,
      manageTemplates(),
    ],
    { left: true },
  );
}

/** Versions `list` of the notes, newest first: model and template, when it was made, a check on `current`. */
function versionMenu(anchor: HTMLElement, d: MeetingDetail, action: string, list: number[], current: number): void {
  const items = list.map((i) => {
    const v = d.summaries[i]!;
    const on = i === current;
    const when = v.createdAt ? tr("Created at {time}, {day}", { time: hhmm(v.createdAt), day: dayLabel(v.createdAt).toLowerCase() }) : "";
    return html`<button class="tpl-item" data-action="${action}" data-i="${i}" role="menuitemradio" aria-checked="${on}"><span class="grow"><span class="tpl-name">${versionLabel(v)}</span>${when ? html`<span class="tpl-hint">${when}</span>` : ""}</span>${on ? ICON.check : ""}</button>`;
  });
  showMenu(anchor, items.reverse(), { left: true });
}

/** Show version `i` of the notes; false = it could not. */
async function showVersion(id: string, i: number): Promise<boolean> {
  const r = await B.selectSummary(id, i);
  if (!r.ok) {
    toast(r.error ?? tr("Could not switch versions"));
    return false;
  }
  S.todoWho = ""; // another model may name other owners
  S.txCmp = null; // compared with the version shown before
  await loadDetail();
  void loadMeetings(); // title and progress in the list follow the version shown
  return true;
}

/** A folder's default template, for its meetings without one of their own. */
function folderTemplateMenu(anchor: HTMLElement, f: Folder): void {
  showMenu(anchor, [
    html`<div class="menu-head">${tr("Default template for this folder")}</div>`,
    ...templateItems("setFolderTemplate", folderTemplate(f) ?? "general"),
    html`<hr>`,
    manageTemplates(),
  ]);
}

export function exportMenu(anchor: HTMLElement, d: MeetingDetail): void {
  showMenu(anchor, [
    d.summary || d.segments.length ? html`<button data-action="openPdf">${tr("Export PDF")}…</button>` : "",
    d.notePath ? html`<button data-action="openNote">${tr("Open notes file (.md)")}</button>` : "",
    d.audio.length && statusOf(d) !== "recording"
      ? html`<button data-action="exportAudio">${tr("Export recording")}${d.audio.includes("mixed") ? "" : " (.m4a)"}…</button>`
      : recordingAway(d)
        ? html`<button disabled>${tr("Export recording")}…</button><div class="menu-note">${tr("The recording is on {computer}.", { computer: recordingAway(d)! })}</div>`
        : "",
    html`<button data-action="reveal">${tr("Show in folder")}</button>`,
  ]);
}

/** The transcript column is open: scroll it to the segment at `sec` (a timestamp of the summary: whole seconds) and keep it highlighted until the next jump. */
function jumpTo(sec: number): void {
  if (S.txQuery !== null) {
    S.txQuery = null;
    renderMain(true);
  }
  // With a player, the paragraph being heard is the marker: move the playback there instead.
  const p = S.player && !S.player.error && S.detail?.id === S.player.id && !S.st?.recording ? S.player : null;
  if (p) {
    // From the paragraph's first word: at the whole second the one before it may still be heard.
    const start = S.detail!.segments[indexAt(S.detail!.segments, sec)]?.start ?? sec;
    const from = Math.max(sec, start);
    seekPlayer(p, from);
    S.activeAt = null;
    for (const r of document.querySelectorAll("#txBody .para.active")) r.classList.remove("active");
    markHeard(from, true);
    return;
  }
  const rows = [...document.querySelectorAll<HTMLElement>("#txBody .para")];
  const starts = rows.map((r) => ({ start: Number(r.dataset.start) }));
  const target = rows[indexAt(starts, sec)];
  if (!target) return;
  S.activeAt = Number(target.dataset.start);
  for (const r of rows) r.classList.toggle("active", r === target);
  const body = $("#txBody")!;
  const [b, r] = [body.getBoundingClientRect(), target.getBoundingClientRect()];
  glide(body, body.scrollTop + (r.top - b.top) - Math.max(8, (b.height - r.height) / 2));
}

export async function back(): Promise<void> {
  if (leaveTpl()) return; // the template editor: back to its list
  if (S.route.view === "settings") return go(S.before.view === "settings" ? { view: "home" } : S.before);
  // A meeting opened from Danh bạ goes back there.
  if (S.route.view === "meeting" && S.before.view === "contacts") return go(S.before);
  return go({ view: "home" });
}

export async function act(action: string, el: HTMLElement): Promise<void> {
  if (action.startsWith("ai") && (await aiAct(action, el))) return;
  if (action.startsWith("ob") && (await obAct(action, el))) return;
  if (action.startsWith("term") && (await termsAct(action, el))) return;
  if (action.startsWith("tpl") && (await tplAct(action, el))) return;
  const id = S.route.view === "meeting" ? S.route.id : "";
  switch (action) {
    case "home":
      S.folderSel = null;
      return go({ view: "home" });
    case "contacts":
      S.folderSel = null;
      return go({ view: "contacts" });
    case "liveTermUse":
    case "liveTermSkip":
    case "liveTermLater":
    case "liveTermReject":
      return liveTermAct(action, el.dataset.key ?? "");
    case "aboutPick":
      return pickAbout(Number(el.dataset.index ?? "-1"));
    case "folder":
      S.folderSel = el.dataset.id!;
      return go({ view: "home" });
    case "addFolder":
      S.addingFolder = true;
      renderSidebar();
      $<HTMLInputElement>("#newFolderName")?.focus();
      return;
    case "openUpdate":
      return B.openUpdate();
    case "installUpdate":
      return B.installUpdate();
    case "dismissUpdate":
      return B.dismissUpdate();
    case "signIn":
      return B.signIn();
    case "cancelSignIn":
      return B.cancelSignIn();
    case "closeGreet":
      return closeGreet();
    case "greetSync":
      closeGreet();
      return openSync("intro");
    case "signOut":
      closeMenu();
      return B.signOut();
    case "profileMenu":
      return toggleProfileMenu();
    case "openPane":
      S.setPane = el.dataset.p as SetPane;
      return go({ view: "settings" });
    case "openLock":
      closeMenu();
      return openLockDialog(el.dataset.k as FeatureId | "pro");
    case "closeLock":
      return closeLockDialog();
    case "lockSignIn":
      closeLockDialog();
      return B.signIn();
    case "openUpgrade":
      closeLockDialog();
      return B.openUpgrade(el.dataset.k === "pro" ? null : (el.dataset.k as FeatureId));
    case "openPrivacyPage":
      return B.openPrivacyPage();
    case "openFeedback":
      closeMenu();
      return openFeedback();
    case "feedbackKind":
      return setFeedbackKind(el.dataset.k as FeedbackKind);
    case "sendFeedback":
      return sendFeedback();
    case "closeFeedback":
      return closeFeedback();
    case "syncPane":
      S.setPane = "sync";
      return go({ view: "settings" });
    case "syncDismiss":
      return B.syncDismiss();
    case "meetingDetect":
      await toggleMeetingDetect(renderMain);
      $('[data-action="meetingDetect"]')?.focus();
      return;
    case "general": {
      const key = el.dataset.key as GeneralSwitch;
      const r = await B.setGeneral(key, el.getAttribute("aria-checked") !== "true");
      if (!r.ok) toast(r.error ?? tr("Could not save."), 4000);
      $(`[data-action="general"][data-key="${key}"]`)?.focus();
      return;
    }
    case "syncKind":
      return setSyncKind(el.dataset.kind as SyncKind);
    case "openSync":
      return openSync("intro");
    case "closeSync":
      return closeSync();
    case "syncStart":
      return syncStep(() => B.syncStart());
    case "syncConfirm":
      return syncStep(() => B.syncConfirm());
    case "syncEnter": {
      const code = $<HTMLInputElement>("#syncInput")?.value.trim();
      return code ? syncStep(() => B.syncEnter(code)) : $("#syncInput")?.focus();
    }
    case "syncLost":
      return openSync("start-over");
    case "syncBack":
      return openSync("enter-code");
    case "syncStartOver":
      return syncStep(() => B.syncStartOver());
    case "showDeleted":
      return showDeleted();
    case "restoreMeeting":
      return restoreDeleted(el.dataset.uid!);
    case "syncOthers":
      await B.syncOthers();
      return;
    case "showSyncCode":
      return showSyncCode();
    case "syncChangeCode":
      return syncStep(() => B.syncChangeCode());
    case "removeComputer":
      return removeComputer(el.dataset.id!);
    case "syncTurnOff":
      return turnOffSync();
    case "syncDeleteAll":
      return deleteSynced();
    case "copySyncCode":
      if (S.syncDlg) await B.copy(S.syncDlg.code);
      return syncNote(tr("Copied"));
    case "saveSyncCode":
      if ((await B.saveSyncCode()).ok) syncNote(tr("Saved"));
      return;
    case "deleteFolder": {
      const f = selFolder();
      if (f && (await B.deleteFolder(f.id))) {
        S.folderSel = null;
        return go({ view: "home" });
      }
      return;
    }
    case "moveMenu":
    case "folderMenu": {
      if (!S.detail) return;
      const m = $("#menu")!;
      if (action !== "moveMenu" && !m.hidden && m.dataset.for === action) return closeMenu();
      const anchor = action === "moveMenu" ? ($('[data-action="folderMenu"]') ?? el) : el;
      m.dataset.for = "folderMenu";
      folderMenu(anchor, S.detail);
      return;
    }
    case "moveTo": {
      closeMenu();
      if (!S.detail) return;
      const to = el.dataset.folder || null;
      if (to === (folderOf(S.detail)?.id ?? null)) return;
      const r = await B.setFolder(S.detail.id, to);
      if (!r.ok) return toast(r.error ?? tr("Could not move."), 4000);
      toast(tr("Moved to “{folder}”", { folder: to ? (folders().find((f) => f.id === to)?.name ?? tr("folder")) : tr("Unfiled") }));
      return;
    }
    case "setTemplate": {
      closeMenu();
      if (!S.detail) return;
      const to = el.dataset.template || null;
      const r = await B.setTemplate(S.detail.id, to);
      if (!r.ok) return toast(r.error ?? tr("Could not change the template."), 4000);
      const name = templateName(templateOf({ template: to, folder: S.detail.folder }));
      toast(S.detail.notePath ? tr("Template “{name}”: summarize again to use it", { name }) : tr("Template “{name}”", { name }), 3000);
      return;
    }
    case "dismissTemplateSuggest": {
      if (!S.detail) return;
      await B.dismissTemplateSuggest(S.detail.id);
      return;
    }
    case "folderTemplateMenu": {
      const f = selFolder();
      if (!f) return;
      const m = $("#menu")!;
      if (!m.hidden && m.dataset.for === action) return closeMenu();
      m.dataset.for = action;
      folderTemplateMenu(el, f);
      return;
    }
    case "setFolderTemplate": {
      closeMenu();
      const f = selFolder();
      if (!f) return;
      const to = el.dataset.template || null;
      const r = await B.setFolderTemplate(f.id, to === "general" ? null : to);
      if (!r.ok) return toast(r.error ?? tr("Could not change the template."), 4000);
      return;
    }
    case "back":
      return back();
    case "new":
      return startNew();
    case "open":
      return go({ view: "meeting", id: el.dataset.id! });
    case "toggleSidebar":
      S.sideHidden = !S.sideHidden;
      pref.set("sideHidden", S.sideHidden ? "1" : "0");
      return renderMain(true);
    case "toTop":
      $(".doc")?.scrollTo({ top: 0, behavior: "smooth" });
      return;
    case "docMenu": {
      if (!S.detail) return;
      const m = $("#menu")!;
      if (!m.hidden && m.dataset.for === action) return closeMenu();
      m.dataset.for = action;
      docMenu(el, S.detail);
      return;
    }
    case "useTemplate": {
      closeMenu();
      const d = S.detail;
      const to = el.dataset.template!;
      if (!d) return;
      const i = versionWith(d, to);
      if (i < 0) {
        await flushNotes();
        if (await B.resummarize(id, to)) S.tab = "summary";
        return;
      }
      if (i !== d.activeSummary && !(await showVersion(id, i))) return;
      S.tab = "summary";
      return renderMain(true);
    }
    case "newTemplate":
      closeMenu();
      S.setPane = "templates";
      await go({ view: "settings" });
      return act("tplBlank", el);
    case "tab":
      closeMenu();
      S.tab = el.dataset.tab as Tab;
      renderMain(true);
      // Nothing written yet: the cursor is there, ready to write.
      if (S.tab === "notes" && !S.notes?.text) $("#myNotes")?.focus();
      return;
    case "runToggle":
      if (S.route.view === "meeting") S.runOpen = S.runOpen === S.route.id ? null : S.route.id;
      return renderMain(true);
    case "ctxToggle":
      if (S.route.view === "meeting") S.ctxOpen = S.ctxOpen === S.route.id ? null : S.route.id;
      return renderMain(true);
    case "txToggle": {
      const open = !$("#txBody");
      S.txFor = open ? (S.detail?.id ?? null) : null;
      closePeek();
      if (!open) {
        S.txQuery = null;
        S.txCmp = null;
        S.activeAt = null;
        silence(); // its player goes with it
      }
      return renderMain(true);
    }
    case "txSearch":
      if (S.detail && hidesTx(S.detail)) S.txFor = S.detail.id;
      S.txQuery = "";
      renderMain(true);
      $<HTMLInputElement>("#txSearch")?.focus();
      return;
    case "txCompare": {
      const t = S.detail ? cmpTargets(S.detail) : [];
      if (S.detail && t.length) await loadCompare(S.detail.id, t[t.length - 1]!);
      return;
    }
    case "txCompareWith":
      closeMenu();
      if (S.detail && Number(el.dataset.i!) !== S.txCmp?.with) await loadCompare(S.detail.id, Number(el.dataset.i!));
      return;
    case "txCompareClose":
      S.txCmp = null;
      return renderMain(true);
    case "txDiffNext":
      return stepDiff(1);
    case "txDiffPrev":
      return stepDiff(-1);
    case "txSearchClose":
      S.txQuery = null;
      return renderMain(true);
    case "stop":
      return requestStop();
    case "continueRecording": {
      await flushNotes();
      const r = await B.continueRecording(id);
      if (!r.ok) toast(S.st?.lastError ?? r.error ?? tr("unknown error"), 6000);
      return;
    }
    case "resummarizeMenu":
    case "processMenu":
    case "createMenuAll":
      if (!S.detail) return;
      $("#menu")!.dataset.for = action;
      rerunMenu($(".doc-tab") ?? $(".btn-split") ?? el, S.detail, action === "resummarizeMenu" ? "useTemplate" : "process");
      return;
    case "createMenu": {
      if (!S.detail) return;
      const m = $("#menu")!;
      if (!m.hidden && m.dataset.for === action) return closeMenu();
      m.dataset.for = action;
      createMenu(el, S.detail);
      return;
    }
    case "process":
      closeMenu();
      await flushNotes();
      await B.process(id, el.dataset.template || undefined);
      return;
    case "resummarize":
      closeMenu();
      await flushNotes();
      if (await B.resummarize(id, el.dataset.template || undefined)) S.tab = "summary";
      return;
    case "exportAudio": {
      closeMenu();
      if (S.exporting) return toast(tr("Another recording is being exported…"));
      S.exporting = true;
      try {
        const r = await B.exportAudio(id);
        if (r.ok) toast(tr("Saved {file}", { file: r.path!.split(/[\\/]/).pop()! }), 3500);
        else if (!r.canceled) toast(r.error ?? tr("Could not export the recording."), 5000);
      } finally {
        S.exporting = false;
      }
      return;
    }
    case "openPdf":
      closeMenu();
      await flushNotes();
      if (S.detail) openPdfDialog(S.detail);
      return;
    case "openNote":
      closeMenu();
      await B.openNote(id);
      return;
    case "reveal":
      closeMenu();
      await B.reveal(id);
      return;
    case "openLog":
      closeMenu();
      await B.openLog(id);
      return;
    case "keepHere": {
      closeMenu();
      const on = !!el.dataset.on;
      const r = await B.setLocalOnly(id, on);
      if (r.canceled) return;
      if (!r.ok) return toast(r.error ?? tr("Could not save."), 5000);
      toast(on ? tr("This meeting stays only on this computer") : tr("This meeting is synced"));
      return;
    }
    case "sharedMic": {
      closeMenu();
      const on = !S.detail?.sharedMic;
      const remade = !!S.detail?.notePath;
      const r = await B.setSharedMic(id, on);
      if (r.canceled) return;
      if (!r.ok) return toast(r.error ?? tr("Could not save."), 5000);
      await loadDetail();
      if (!remade) toast(on ? tr("The notes will tell apart the voices on your mic") : tr("Everything on your mic will be “Me”"));
      return;
    }
    case "trash":
      closeMenu();
      if (await B.trash(id)) {
        await loadMeetings();
        return go({ view: "home" });
      }
      return;
    case "more":
    case "exportMenu":
      if (S.detail) {
        const m = $("#menu")!;
        if (!m.hidden && m.dataset.for === action) return closeMenu();
        m.dataset.for = action;
        if (action === "more") moreMenu(el, S.detail);
        else exportMenu(el, S.detail);
      }
      return;
    case "lineEdit":
    case "lineMenu":
    case "lineBelow":
    case "lineConvert":
    case "lineDelete":
    case "lineTodo":
    case "undoSummary":
      return lineAction(action, el);
    case "noteMenu":
    case "noteTodo":
    case "noteDelete":
    case "undoNotes":
      return noteAction(action, el);
    case "lineCheck":
    case "lineShorten":
    case "askRetry":
    case "askClose":
    case "askTake":
      return askAction(action, el);
    case "todo": {
      if (!S.detail?.summary || !id) return;
      const text = todoText(S.detail.summary, Number(el.dataset.i!));
      const done = el.getAttribute("aria-checked") !== "true";
      // A line being typed is saved first: it may move this one.
      if (S.lineEdit && !(await settleLine())) return;
      const i = todoIndex(S.detail?.summary ?? "", Number(el.dataset.i!), text);
      if (!S.detail?.summary || S.detail.id !== id || i < 0) return;
      const before = S.detail.summary;
      // Optimistic: flip the line locally, then save; put it back if saving fails.
      const after = flipTodo(before, i, done);
      S.detail.summary = after;
      renderMain(true);
      const r = await B.setTodo(id, i, done, text);
      if (r.ok) void loadMeetings(); // the list shows each meeting's progress
      if (!r.ok) {
        if (S.detail?.id === id && S.detail.summary === after) S.detail.summary = before;
        renderMain(true);
        toast(r.error ?? tr("Could not save."));
      }
      return;
    }
    case "copyTranscript":
      closeMenu();
      if (S.detail?.segments.length) {
        await B.copy(transcriptText(S.detail));
        toast(tr("Transcript copied"));
      }
      return;
    case "copySummary":
      closeMenu();
      if (S.detail?.summary) {
        await B.copy(S.detail.summary);
        toast(tr("Summary copied (markdown)"));
      }
      return;
    case "jump":
      return S.detail && hidesTx(S.detail) ? pinPeek(el) : jumpTo(Number(el.dataset.t!));
    case "peekPlay":
      return playPeek();
    case "peekOpen": {
      if (!S.detail || !S.peek) return;
      const { sec } = S.peek;
      S.txFor = S.detail.id;
      renderMain(true);
      closePeek(); // the column is there: what plays goes on in it
      const p = S.player;
      return p && isPlayingNow(p) ? markHeard(playerTime(p), true) : jumpTo(sec);
    }
    case "playToggle": {
      const p = S.detail ? ensurePlayer(S.detail) : null;
      if (!p) return;
      return isPlayingNow(p) ? pausePlayer() : void (await playPlayer(p));
    }
    case "playRate": {
      if (!S.player) return;
      S.player.rate = RATES[(RATES.indexOf(S.player.rate) + 1) % RATES.length]!;
      for (const a of S.player.els) a.playbackRate = S.player.rate;
      el.textContent = `${S.player.rate}×`;
      return;
    }
    case "playFrom": {
      // The word clicked, not just the paragraph.
      // Selecting text in the transcript is not a click to play.
      if (!window.getSelection()?.isCollapsed) return;
      const p = S.player;
      if (!p || S.detail?.id !== p.id) return;
      const at = S.lastClick ? wordTimeAt(el, S.lastClick.x, S.lastClick.y) : null;
      seekPlayer(p, at ?? Number(el.dataset.start!));
      if (S.peek && el.closest("#peek")) S.peek.played = true;
      if (!isPlayingNow(p)) await playPlayer(p);
      return;
    }
    case "playSpeaker": {
      pausePlayer();
      const sp = el.dataset.sp!;
      const load = async () => {
        const bytes = await B.speakerClip(id, sp);
        if (!bytes) toast(tr("No voice sample to play"));
        return bytes;
      };
      return toggleSample(`${id}/${sp}`, load, () => renderMain(true));
    }
    case "playContact":
      return playContact(el.dataset.voice!);
    case "nameSpeaker": {
      const sp = el.dataset.sp!;
      const input = document.querySelector<HTMLInputElement>(`input[data-speaker="${CSS.escape(sp)}"]`);
      const name = input?.value.trim() ?? "";
      if (!name) {
        input?.focus();
        return;
      }
      const r = await B.nameSpeaker(id, sp, name);
      if (!r.ok) {
        toast(r.error ?? tr("Could not save the name"));
        return;
      }
      toast(tr("Saved the voice “{name}”", { name }));
      await loadDetail();
      return renderMain(true);
    }
    case "deleteVoice":
      if (
        !confirm(tr("Delete the saved voice of “{name}”? Later meetings will no longer recognize this person.", { name: el.dataset.name! }))
      )
        return;
      await B.deleteVoice(el.dataset.voice!);
      if (S.playing?.key === contactKey(el.dataset.voice!)) stopPlaying();
      if (S.route.view === "contacts") await loadContacts();
      else S.voices = await B.listVoices();
      renderSidebar();
      return renderMain(true);
    case "manageTemplates":
      closeMenu();
      S.setPane = "templates";
      return go({ view: "settings" });
    case "versionMenu":
    case "txCompareMenu": {
      const d = S.detail;
      if (!d) return;
      const m = $("#menu")!;
      if (!m.hidden && m.dataset.for === action) return closeMenu();
      m.dataset.for = action;
      if (action === "versionMenu") versionMenu(el, d, "summaryVersion", [...d.summaries.keys()], d.activeSummary);
      else versionMenu(el, d, "txCompareWith", cmpTargets(d), S.txCmp?.with ?? -1);
      return;
    }
    case "summaryVersion": {
      closeMenu();
      const i = Number(el.dataset.i!);
      if (!S.detail || !id || i === S.detail.activeSummary) return;
      if (await showVersion(id, i)) renderMain(true);
      return;
    }
    case "todoWhoMenu": {
      const m = $("#menu")!;
      if (!m.hidden && m.dataset.for === action) return closeMenu();
      m.dataset.for = action;
      showMenu(
        el,
        S.todoOwners.map(
          (o, i) =>
            html`${i === 1 ? html`<hr>` : ""}<button data-action="todoWho" data-who="${o.key}" role="menuitemradio" aria-checked="${o.key === S.todoWho}"><span class="grow">${o.label}</span><span class="menu-n">${o.n}</span>${o.key === S.todoWho ? ICON.check : ""}</button>`,
        ),
      );
      return;
    }
    case "todoWho":
      closeMenu();
      S.todoWho = el.dataset.who ?? "";
      return renderMain();
    case "saveProfile": {
      const r = await B.setProfileName($<HTMLInputElement>("#profileName")?.value ?? "");
      if (r.ok) dropDraft("#profileName", r.name);
      if (S.st) S.st.profileName = r.name;
      S.profileStatus = r.ok
        ? {
            kind: "ok",
            text: r.name ? tr("Saved. Items for “Me” will show as “{name}”.", { name: r.name }) : tr("Name cleared. The app shows “Me”."),
          }
        : { kind: "bad", text: r.error ?? tr("Could not save.") };
      return renderMain();
    }
    case "saveAbout": {
      const r = await B.setProfileAbout($<HTMLTextAreaElement>("#profileAbout")?.value ?? "");
      if (r.ok) dropDraft("#profileAbout", r.about);
      if (S.st) S.st.profileAbout = r.about;
      S.aboutStatus = r.ok
        ? {
            kind: "ok",
            text: r.about ? tr("Saved. New notes use this context.") : tr("Cleared. Notes are written without context about you."),
          }
        : { kind: "bad", text: r.error ?? tr("Could not save.") };
      return renderMain();
    }
    case "setPane":
      S.setPane = el.dataset.p as SetPane;
      S.modelsStatus = null;
      if (S.setPane === "terms") await loadTerms();
      if (S.setPane === "sync") void loadComputers(true);
      return renderMain();
    case "downloadModel":
      S.modelsStatus = null;
      S.models = await B.downloadModel(el.dataset.id!);
      return renderMain();
    case "ensureModels":
      S.models = await B.ensureModels();
      return renderMain();
    case "cancelDownload":
      S.models = await B.cancelDownload(el.dataset.id!);
      return renderMain();
    case "deleteModel": {
      const name = el.dataset.name!;
      if (!confirm(tr("Delete {model} ({size})? You can download it again later.", { model: name, size: el.dataset.size! }))) return;
      const r = await B.deleteModel(el.dataset.id!);
      S.models = r.models;
      S.modelsStatus = r.ok
        ? { kind: "ok", text: tr("Deleted {model}.", { model: name }) }
        : { kind: "bad", text: r.error ?? tr("Could not delete.") };
      return renderMain();
    }
    case "closePdf":
      closePdfDialog();
      return;
    case "exportPdf":
      await exportPdf();
      return;
    case "openClaudeCodeSetup":
      return void B.openClaudeCodeSetup();
    case "revealModels":
      return void B.revealModels();
    case "theme":
      S.theme = el.dataset.t as Theme;
      pref.set("theme", S.theme);
      applyTheme();
      return renderMain();
  }
}

/** Sidebar "new folder" field: create it and show it. Empty name = cancel. */
async function createFolderFrom(input: HTMLInputElement): Promise<void> {
  const name = input.value.trim();
  if (!name) {
    S.addingFolder = false;
    return renderSidebar();
  }
  const r = await B.createFolder(name);
  if (!r.ok || !r.folder) return toast(r.error ?? tr("Could not create the folder."), 4000);
  const f = r.folder;
  S.addingFolder = false;
  S.st = S.st ? { ...S.st, folders: [...folders().filter((x) => x.id !== f.id), f] } : S.st;
  S.folderSel = f.id;
  await go({ view: "home" });
}

/** DOM listeners and setup of this module; app.ts calls it once, in order. */
export function installActions(): void {
  document.addEventListener("click", (e) => {
    S.lastClick = { x: e.clientX, y: e.clientY };
    const el = (e.target as HTMLElement).closest<HTMLElement>("[data-action]");
    if (!el) {
      if (!(e.target as HTMLElement).closest("#menu")) closeMenu();
      return;
    }
    if (el.tagName === "BUTTON" && (el as HTMLButtonElement).disabled) return;
    // Resume comes where the stop button was: the second click of a double-click on stop must not go on recording.
    if (e.detail > 1 && el.dataset.action === "continueRecording") return;
    if (
      !el.closest("#menu") &&
      ![
        "more",
        "exportMenu",
        "folderMenu",
        "docMenu",
        "versionMenu",
        "txCompareMenu",
        "createMenu",
        "folderTemplateMenu",
        "todoWhoMenu",
        "lineMenu",
        "noteMenu",
        "tplMenu",
        "tplNew",
        "profileMenu",
        "aiMenu",
      ].includes(el.dataset.action!)
    )
      closeMenu();
    void act(el.dataset.action!, el);
  });
  document.addEventListener("change", (e) => {
    const t = e.target as HTMLSelectElement;
    if (t.id === "plSeek" && S.player) {
      S.player.dragging = false;
      patchPlayer();
      return;
    }
    if (t.id === "uiLang") {
      // Main reloads this window in the new language (back on Cài đặt) when the language changes.
      void flushNotes().then(() => B.setLanguage(t.value as LangPref));
      return;
    }
  });
  document.addEventListener("input", (e) => {
    const t = e.target as HTMLInputElement;
    if (t.id === "plSeek" && S.player) {
      S.player.dragging = true;
      seekPlayer(S.player, Number(t.value));
      S.userScrollAt = 0;
      return;
    }
    if (t.id === "txSearch") {
      S.txQuery = t.value;
      renderTx();
    }
    if (t.id === "termSearch") filterTerms(t.value);
    if (t.dataset.tpl) tplTyped();
    if (t.id === "contactSearch") filterContacts(t.value);
  });
  document.addEventListener("keydown", (e) => {
    const t = e.target as HTMLElement;
    if (t.id === "profileName" && e.key === "Enter") {
      e.preventDefault();
      void act("saveProfile", t);
    }
    // Title rename: commit on Enter / blur.
    if (t.id === "title" && e.key === "Enter") {
      e.preventDefault();
      t.blur();
    }
    if (t.id === "title" && e.key === "Escape" && S.detail) {
      t.textContent = S.detail.title;
      t.blur();
    }
    if (t.id === "newTerm" && e.key === "Enter") {
      e.preventDefault();
      void addTermFrom(t as HTMLInputElement);
    }
    if (t.id === "newFolderName" && e.key === "Enter") {
      e.preventDefault();
      void createFolderFrom(t as HTMLInputElement);
    }
    if (t.id === "newFolderName" && e.key === "Escape") {
      S.addingFolder = false;
      renderSidebar();
    }
    if (t instanceof HTMLInputElement && t.dataset.contact && e.key === "Enter") {
      e.preventDefault();
      t.blur();
    }
    if (t instanceof HTMLInputElement && t.dataset.contact && e.key === "Escape") resetContactField(t);
    if (t.id === "folderName" && e.key === "Enter") {
      e.preventDefault();
      t.blur();
    }
    if (t.id === "folderName" && e.key === "Escape") {
      t.textContent = selFolder()?.name ?? "";
      t.blur();
    }
    if (t instanceof HTMLInputElement && t.dataset.key && t.value.trim() && e.key === "Enter") {
      const btn = document.querySelector<HTMLElement>(`button[data-action="aiKeyGo"][data-k="${t.dataset.key}"]`);
      if (btn) void act("aiKeyGo", btn);
    }
    if (/^custom(Url|Key)-/.test(t.id) && e.key === "Enter") void act("aiServerSave", t);
    if (t.id === "customModel" && e.key === "Enter") void act("aiCustomSave", t);
    if (t.id === "txSearch" && e.key === "Escape") void act("txSearchClose", t);
    if (t.dataset.speaker && e.key === "Enter") {
      const btn = document.querySelector<HTMLElement>(`button[data-action="nameSpeaker"][data-sp="${CSS.escape(t.dataset.speaker)}"]`);
      if (btn) void act("nameSpeaker", btn);
    }
    if (t.dataset.action === "todo" && (e.key === " " || e.key === "Enter")) {
      e.preventDefault();
      void act("todo", t);
    }
    if ((MAC ? cmdKey(e) && e.key === "[" : e.altKey && e.key === "ArrowLeft") && S.route.view !== "home" && S.route.view !== "contacts")
      void back();
    if (cmdKey(e) && e.key === "s" && S.tplEdit && $(".tpl-form")) {
      e.preventDefault();
      void act("tplSave", t);
    }
    if (cmdKey(e) && e.key === "f" && ($("#txBody") || S.detail?.segments.length)) {
      e.preventDefault();
      if (S.txQuery === null) void act("txSearch", t);
      else $<HTMLInputElement>("#txSearch")?.focus();
    }
    if (e.key === "Escape") closeMenu();
    // Space = play/pause, when typing or a focused control does not own the key.
    if (
      e.key === " " &&
      !e.metaKey &&
      !e.ctrlKey &&
      S.route.view === "meeting" &&
      S.detail?.audio.length &&
      ($("#txBody") || S.peek) && // else there is no player to be seen
      (t === document.body || t.id === "peek" || t.classList.contains("para"))
    ) {
      e.preventDefault();
      void act($("#txBody") ? "playToggle" : "peekPlay", t);
    }
  });
  document.addEventListener("scroll", (e) => (e.target as HTMLElement).classList?.contains("doc") && patchTopTitle(), {
    capture: true, // it does not bubble
    passive: true,
  });
  // Scrolling the transcript by hand pauses "follow the audio" for a moment (the scrollbar: a press on the box itself).
  document.addEventListener("wheel", (e) => (e.target as HTMLElement).closest?.("#txBody") && (S.userScrollAt = Date.now()), {
    passive: true,
  });
  document.addEventListener("pointerdown", (e) => (e.target as HTMLElement).id === "txBody" && (S.userScrollAt = Date.now()));
  document.addEventListener("focusin", (e) => (e.target as HTMLElement).id === "myNotes" && tellNotesFocus());
  document.addEventListener(
    "blur",
    (e) => {
      const t = e.target;
      if (t instanceof HTMLElement && t.id === "myNotes") {
        void flushNotes();
        setTimeout(tellNotesFocus, 0); // once the focus has moved
        return;
      }
      if (t instanceof HTMLInputElement && t.id === "newFolderName" && S.addingFolder) {
        // Clicking elsewhere: a typed name stays in the field (Enter creates it); an empty field closes.
        if (!t.value.trim()) {
          S.addingFolder = false;
          setTimeout(renderSidebar, 0); // after the click that moved focus is handled
        }
        return;
      }
      if (t instanceof HTMLInputElement && t.dataset.contact) {
        void saveContactField(t);
        return;
      }
      if (t instanceof HTMLElement && t.id === "folderName") {
        const f = selFolder();
        const v = (t.textContent ?? "").replace(/\s+/g, " ").trim();
        // `was`: as it was drawn. Untouched, the name known by now may be newer (synced from another computer).
        if (f && v && v !== t.dataset.was && v !== f.name) {
          t.dataset.was = v;
          void B.renameFolder(f.id, v).then((r) => {
            if (!r.ok) {
              toast(r.error ?? tr("Could not rename."), 4000);
              t.textContent = f.name;
            }
          });
        } else if (f) t.textContent = f.name;
        return;
      }
      if (!(t instanceof HTMLElement) || t.id !== "title" || !S.detail || S.route.view !== "meeting") return;
      const v = (t.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
      if (v && v !== t.dataset.was && v !== S.detail.title) {
        S.detail.title = t.dataset.was = v;
        S.detail.untitled = false;
        void B.rename(S.detail.id, v).then(loadMeetings);
      } else t.textContent = S.detail.title;
    },
    true,
  );
  // Closing or reloading the window: send what was typed (the IPC message leaves before the page goes).
  window.addEventListener("beforeunload", () => void flushNotes());
  $<HTMLInputElement>("#search")!.addEventListener("input", (e) => {
    S.query = (e.target as HTMLInputElement).value;
    if (S.route.view !== "home") void go({ view: "home" });
    else renderMain();
  });
}
