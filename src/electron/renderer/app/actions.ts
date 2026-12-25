/** Data loading, navigation, and every user action (clicks, keys, inputs). */
import { $, B, MAC, S, applyTheme, cmdKey, pref } from "./state.js";
import type { Route, SetPane, Tab, Theme } from "./state.js";
import { html, setHtml, type HtmlValue } from "./html.js";
import { ICON, folderOf, folderTemplate, folders, selFolder, statusOf, templateName, templateOf, templates, toast, tr } from "./ui.js";
import { dropDraft, renderMain, renderSidebar } from "./shell.js";
import { startNew } from "./home.js";
import {
  cmpTargets,
  flushNotes,
  keepItem,
  loadCompare,
  recordingAway,
  requestStop,
  stepDiff,
  stopPlaying,
  tellNotesFocus,
  toggleSample,
} from "./meeting.js";
import {
  RATES,
  closePlayer,
  ensurePlayer,
  isPlayingNow,
  markHeard,
  patchPlayer,
  pausePlayer,
  playPlayer,
  seekPlayer,
  wordTimeAt,
} from "./player.js";
import { flipTodo, renderTx, todoIndex, todoText, transcriptText } from "./transcript.js";
import { askAction } from "./line-ask.js";
import { lineAction, settleLine } from "./line-edit.js";
import { noteAction } from "./notes-edit.js";
import { liveTermAct, pickAbout, setLiveFolder } from "./live.js";
import { loadSettings } from "./settings.js";
import { closeKeyDialog, connectKey, keyOf, openKeyDialog, ownerName, removeKeyText } from "./key-dialog.js";
import { closeLockDialog, openLockDialog } from "./lock.js";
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
import { obAct } from "./onboarding.js";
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

/** A local model becomes the choice: `ref` already chosen = nothing to write. */
async function pickLocal(kind: "whisper" | "llm", ref: string): Promise<string | null> {
  if (ref === (kind === "whisper" ? S.models?.whisper.ref : S.models?.llm.ref)) return null;
  const r = await B.selectModel(kind, ref);
  S.models = r.models;
  S.settings = r.settings;
  return r.ok ? null : (r.error ?? tr("Could not save."));
}

/**
 * Cài đặt → Model AI, "Use": `whisper:<ref>`, `soniox` (speech) or `local:<ref>`, `api:<provider>:<model>`, `cc:<model>` (notes).
 * Sets the engine / provider and its model together. A cloud model without a key asks for it first: nothing changes
 * until the key works (key-dialog.ts calls back here with the same choice).
 */
async function chooseAi(v: string): Promise<void> {
  const [kind, rest = ""] = v.split(/:(.*)/s);
  const speech = kind === "whisper" || kind === "soniox";
  const owner = kind === "soniox" ? "soniox" : kind === "api" ? (rest.split(":")[0] as ApiProviderId) : null;
  if (owner && S.settings && !keyOf(S.settings, owner).source) return openKeyDialog(owner, v);
  S.modelStatus = null;
  S.modelsStatus = null;
  S.customModel = null;
  let error: string | null = null;
  if (kind === "whisper" || kind === "local") {
    error = await pickLocal(kind === "whisper" ? "whisper" : "llm", rest);
    if (!error) S.settings = speech ? await B.setAsrEngine("whisper-local") : await B.setProvider("local");
  } else if (kind === "soniox") S.settings = await B.setAsrEngine("soniox");
  else if (kind === "api") {
    const [p, model = ""] = rest.split(/:(.*)/s) as [ApiProviderId, string];
    const r = await B.setModel(p, model);
    S.settings = r.ok ? await B.setProvider(p) : r.settings;
    if (!r.ok) error = r.error ?? tr("Could not save.");
  } else if (kind === "cloud") {
    const r = await B.setCloudModel(rest);
    S.settings = r.ok ? await B.setProvider("cloud") : r.settings;
    if (!r.ok) error = r.error ?? tr("Could not save.");
  } else if (kind === "cc") {
    const r = await B.setClaudeCodeModel(rest);
    S.settings = r.ok ? await B.setProvider("claude-code") : r.settings;
    if (!r.ok) error = r.error ?? tr("Could not save.");
  }
  if (error) S[speech ? "modelsStatus" : "modelStatus"] = { kind: "bad", text: error };
  renderMain(true);
}

export async function go(r: Route, o: { tab?: Tab } = {}): Promise<void> {
  const changed = JSON.stringify(r) !== JSON.stringify(S.route);
  if (changed && (r.view === "settings" || r.view === "meeting")) S.before = S.route;
  S.route = r;
  if (changed) {
    void flushNotes();
    stopPlaying(); // a voice sample: its stop button is on the page being left
    if (r.view !== "meeting" || r.id !== S.player?.id) closePlayer();
    // Until loadDetail resolves, state pushes re-render: never draw (or act on) the previous meeting under this route.
    if (r.view !== "meeting" || S.detail?.id !== r.id) S.detail = null;
    S.tab = o.tab ?? "summary";
    S.keyStatus = {};
    S.customModel = null;
    S.modelStatus = null;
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
  $("#profileBtn")!.setAttribute("aria-expanded", "false");
}

/** Below the anchor, right edges lined up (`left`: left edges); `above`: over it, left edges lined up (the profile button). */
export function showMenu(anchor: HTMLElement, items: HtmlValue[], o: { above?: boolean; left?: boolean } = {}): void {
  const m = $("#menu")!;
  setHtml(m, html`${items}`);
  m.hidden = false;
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
  showMenu(anchor, [
    busy
      ? ""
      : d.notePath
        ? html`<button data-action="resummarizeMenu">${tr("Summarize again")}…</button><button data-action="processMenu"${away ? html` disabled` : ""}>${tr("Recreate notes")}…</button>${away ? html`<div class="menu-note">${tr("The recording is on {computer}.", { computer: away })}</div>` : ""}`
        : html`<button data-action="process">${tr("Create notes")}</button>`,
    copy.length ? html`${busy ? "" : html`<hr>`}${copy}` : "",
    html`<hr><button data-action="moveMenu">${tr("Move to folder…")}</button>`,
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

/** The meeting's summary template: one of them, or back to its folder's when it has one. */
export function templateMenu(anchor: HTMLElement, d: MeetingDetail): void {
  const fromFolder = folderTemplate(folderOf(d));
  showMenu(anchor, [
    html`<div class="menu-head">${tr("Summary template")}</div>`,
    ...templateItems("setTemplate", templateOf(d)),
    d.template !== null && fromFolder
      ? html`<hr><button data-action="setTemplate" data-template="">${tr("Use the folder's template ({name})", { name: templateName(fromFolder) })}</button>`
      : html`<hr>`,
    manageTemplates(),
  ]);
}

/**
 * "Tóm tắt lại" / "Tạo lại ghi chú" from the ⋯ menu: pick the template first (the meeting's is checked). Main asks to
 * confirm and only then makes it the meeting's own.
 */
function rerunMenu(anchor: HTMLElement, d: MeetingDetail, action: "resummarize" | "process"): void {
  showMenu(anchor, [
    html`<div class="menu-head">${action === "resummarize" ? tr("Summarize again with template") : tr("Recreate notes with template")}</div>`,
    ...templateItems(action, templateOf(d)),
    html`<hr>`,
    manageTemplates(),
  ]);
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
    // Mixing the two tracks into one .m4a needs macOS (adapters/audio/export.ts); an imported file is only copied.
    d.audio.length && statusOf(d) !== "recording" && (MAC || d.audio.includes("mixed"))
      ? html`<button data-action="exportAudio">${tr("Export recording")}${d.audio.includes("mixed") ? "" : " (.m4a)"}…</button>`
      : recordingAway(d)
        ? html`<button disabled>${tr("Export recording")}…</button><div class="menu-note">${tr("The recording is on {computer}.", { computer: recordingAway(d)! })}</div>`
        : "",
    html`<button data-action="reveal">${tr("Show in folder")}</button>`,
  ]);
}

/** Scroll the transcript to the segment at `sec` and keep it highlighted until the next jump. */
function jumpTo(sec: number): void {
  if (S.txQuery !== null) {
    S.txQuery = null;
    renderMain(true);
  }
  // With a player, the paragraph being heard is the marker: move the playback there instead.
  const p = S.player && !S.player.error && S.detail?.id === S.player.id && !S.st?.recording ? S.player : null;
  if (p) {
    seekPlayer(p, sec);
    S.activeAt = null;
    for (const r of document.querySelectorAll("#txBody .para.active")) r.classList.remove("active");
    markHeard(sec, true);
    return;
  }
  const rows = [...document.querySelectorAll<HTMLElement>("#txBody .para")];
  let target = rows[0];
  for (const r of rows) if (Number(r.dataset.start) <= sec + 0.5) target = r;
  if (!target) return;
  S.activeAt = Number(target.dataset.start);
  for (const r of rows) r.classList.toggle("active", r === target);
  target.scrollIntoView({ block: "center", behavior: "smooth" });
}

export async function back(): Promise<void> {
  if (leaveTpl()) return; // the template editor: back to its list
  if (S.route.view === "settings") return go(S.before.view === "settings" ? { view: "home" } : S.before);
  // A meeting opened from Danh bạ goes back there.
  if (S.route.view === "meeting" && S.before.view === "contacts") return go(S.before);
  return go({ view: "home" });
}

export async function act(action: string, el: HTMLElement): Promise<void> {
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
    case "dismissUpdate":
      return B.dismissUpdate();
    case "signIn":
      return B.signIn();
    case "cancelSignIn":
      return B.cancelSignIn();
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
      return openLockDialog(el.dataset.k as FeatureId);
    case "closeLock":
      return closeLockDialog();
    case "lockSignIn":
      closeLockDialog();
      return B.signIn();
    case "openUpgrade":
      closeLockDialog();
      return B.openUpgrade(el.dataset.k as FeatureId);
    case "syncPane":
      S.setPane = "sync";
      return go({ view: "settings" });
    case "syncDismiss":
      return B.syncDismiss();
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
    case "templateMenu": {
      if (!S.detail) return;
      const m = $("#menu")!;
      if (!m.hidden && m.dataset.for === action) return closeMenu();
      m.dataset.for = action;
      templateMenu(el, S.detail);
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
    case "tab":
      S.tab = el.dataset.tab as Tab;
      renderMain(true);
      // Nothing written yet: the cursor is there, ready to write.
      if (S.tab === "notes" && !S.notes?.text) $("#myNotes")?.focus();
      return;
    case "runToggle":
      if (S.route.view === "meeting") S.runOpen = S.runOpen === S.route.id ? null : S.route.id;
      return renderMain(true);
    case "txSearch":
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
    case "pause":
      await B.pause();
      return;
    case "resummarizeMenu":
    case "processMenu":
      if (!S.detail) return;
      $("#menu")!.dataset.for = action;
      rerunMenu($('[data-action="more"]') ?? el, S.detail, action === "processMenu" ? "process" : "resummarize");
      return;
    case "process":
      closeMenu();
      await flushNotes();
      await B.process(id, el.dataset.template || undefined);
      return;
    case "resummarize":
      closeMenu();
      await flushNotes();
      await B.resummarize(id, el.dataset.template || undefined);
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
      return jumpTo(Number(el.dataset.t!));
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
    case "summaryVersion": {
      const i = Number(el.dataset.i!);
      if (!S.detail || !id || i === S.detail.activeSummary) return;
      const r = await B.selectSummary(id, i);
      if (!r.ok) {
        toast(r.error ?? tr("Could not switch versions"));
        return;
      }
      S.todoWho = ""; // another model may name other owners
      S.txCmp = null; // compared with the version shown before
      await loadDetail();
      void loadMeetings(); // title and progress in the list follow the version shown
      return renderMain(true);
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
    case "chooseAi":
      return chooseAi(el.dataset.v!);
    case "toggleAllModels": {
      const task = el.dataset.task as "asr" | "llm";
      S.allModels[task] = !S.allModels[task];
      S.customModel = null;
      return renderMain();
    }
    case "openKey":
      return openKeyDialog(el.dataset.k as KeyOwner, null);
    case "closePdf":
      closePdfDialog();
      return;
    case "exportPdf":
      await exportPdf();
      return;
    case "closeKey":
      return closeKeyDialog();
    case "connectKey": {
      const r = await connectKey();
      if (!r) return; // refused (said in the dialog), or closed meanwhile
      if (r.choice) return chooseAi(r.choice);
      return renderMain();
    }
    case "customModel":
      S.customModel = el.dataset.p as ApiProviderId;
      renderMain();
      $<HTMLInputElement>("#customModel")?.focus();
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
    case "removeKey": {
      const k = el.dataset.k as KeyOwner;
      if (!confirm(removeKeyText(k))) return;
      const r = k === "soniox" ? await B.setSonioxKey(null) : await B.setKey(k, null);
      S.settings = r.settings;
      S.keyStatus[k] = r.ok
        ? { kind: "ok", text: tr("Key removed from the app.") }
        : { kind: "bad", text: r.error ?? tr("Could not save.") };
      return renderMain();
    }
    case "saveModel": {
      const p = el.dataset.p as ApiProviderId;
      const input = $<HTMLInputElement>("#customModel");
      const v = input?.value ?? "";
      if (!v.trim()) {
        input?.focus();
        return;
      }
      const r = await B.setModel(p, v);
      S.settings = r.ok ? await B.setProvider(p) : r.settings;
      if (r.ok) S.customModel = null;
      S.modelStatus = r.ok
        ? { kind: "ok", text: tr("Chose {model}.", { model: v.trim() }) }
        : { kind: "bad", text: r.error ?? tr("Could not save.") };
      return renderMain(true);
    }
    case "testKey": {
      const k = el.dataset.k as KeyOwner;
      S.keyStatus[k] = { kind: "busy", text: tr("Checking the key with {name}…", { name: ownerName(k) }) };
      renderMain();
      let r: Result;
      if (k === "soniox") r = await B.testSonioxKey();
      else {
        const x = await B.testKey(k);
        S.settings = x.settings;
        r = x;
      }
      S.keyStatus[k] = r.ok ? { kind: "ok", text: tr("The key works.") } : { kind: "bad", text: r.error ?? tr("The key does not work.") };
      return renderMain();
    }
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
    if (
      !el.closest("#menu") &&
      ![
        "more",
        "exportMenu",
        "folderMenu",
        "templateMenu",
        "folderTemplateMenu",
        "todoWhoMenu",
        "lineMenu",
        "noteMenu",
        "tplMenu",
        "tplNew",
        "profileMenu",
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
    if (t.id === "liveFolder" && S.detail) {
      void setLiveFolder(S.detail, t.value || null);
      return;
    }
    if (t.id === "uiLang") {
      // Main reloads this window in the new language (back on Cài đặt) when the language changes.
      void flushNotes().then(() => B.setLanguage(t.value as LangPref));
      return;
    }
    if (t.id === "meetingDetect") {
      S.webAsking = t.value === "on";
      renderMain();
      void B.setMeetingDetect(t.value === "on")
        .then((m) => {
          if (S.st) S.st.meetingDetect = m;
        })
        .finally(() => {
          S.webAsking = false;
          renderMain();
        });
      return;
    }
    if (t.id === "meetingLanguage") {
      void B.setMeetingLanguage(t.value as MeetingLanguage).then((r) => {
        S.settings = r;
        renderMain(true);
      });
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
    if (t.id === "keyInput" && e.key === "Enter") void act("connectKey", t);
    if (t.id === "customModel" && e.key === "Enter") {
      const btn = document.querySelector<HTMLElement>(`button[data-action="saveModel"]`);
      if (btn) void act("saveModel", btn);
    }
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
    if (cmdKey(e) && e.key === "f" && $("#txBody")) {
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
      (t === document.body || t.classList.contains("para"))
    ) {
      e.preventDefault();
      void act("playToggle", t);
    }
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
