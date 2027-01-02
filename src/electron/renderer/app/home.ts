/** Home: meeting list by folder, search, new recording. */
import { B, S } from "./state.js";
import { fold } from "./search.js";
import { EMPTY, html, type Html } from "./html.js";
import {
  ICON,
  clock,
  dayLabel,
  folderOf,
  folderTemplate,
  gb,
  hhmm,
  minutes,
  selFolder,
  statusOf,
  syncMark,
  templateName,
  toast,
  tr,
} from "./ui.js";
import { renderMain } from "./shell.js";
import { syncStoppedBar } from "./sync.js";
import { go, loadMeetings } from "./actions.js";

// ───────────────────────── home ─────────────────────────

export function rowSub(m: MeetingItem): string {
  const f = S.folderSel === null ? folderOf(m) : null;
  const tags = f ? ` · ${f.name}` : "";
  switch (statusOf(m)) {
    case "recording":
      return `${tr("recording")} · ${clock((Date.now() - (S.st?.recording?.startedAt ?? Date.now())) / 1000)}${tags}`;
    case "processing":
      return `${minutes(m.durationSec)}${tags}`;
    case "queued":
      return `${minutes(m.durationSec)} · ${S.st?.queueWait ?? tr("waiting")}`;
    case "stopped":
      return `${minutes(m.durationSec)}${tags}`;
    case "failed":
      return `${minutes(m.durationSec)} · ${m.error ? m.error : tr("error while creating notes")}`;
    default:
      return `${minutes(m.durationSec)}${tags}${m.todos ? ` · ${tr("{done}/{total} items done", { done: m.todos.done, total: m.todos.total })}` : ""}`;
  }
}

function rowPill(m: MeetingItem): Html {
  switch (statusOf(m)) {
    case "recording":
      return html`<span class="tag-pill rec"><i></i>${tr("Recording")}</span>`;
    case "processing":
      return html`<span class="tag-pill busy">${tr("Creating notes")}</span>`;
    case "queued":
      return html`<span class="tag-pill wait">${tr("Waiting")}</span>`;
    case "failed":
      return html`<span class="tag-pill fail">${tr("Error")}</span>`;
    case "stopped":
      return m.hasNote ? EMPTY : html`<span class="tag-pill wait">${tr("Not summarized")}</span>`;
    default:
      return EMPTY;
  }
}

/** Folder page: name (click to rename), delete. */
function folderHead(f: Folder): Html {
  return html`<h1 class="h1 title-input" id="folderName" data-was="${f.name}" contenteditable="plaintext-only" spellcheck="false" role="textbox" aria-label="${tr("Folder name")}" title="${tr("Click to rename")}">${f.name}</h1>
    <div class="folder-bar"><button class="meta-pick" data-action="folderTemplateMenu" title="${tr("Summary template of this folder's meetings, unless a meeting has its own")}" aria-haspopup="menu">${tr("Default template: {name}", { name: templateName(folderTemplate(f) ?? "general") })}${ICON.caret}</button><span class="grow"></span>
      <button class="btn" data-action="deleteFolder">${tr("Delete folder…")}</button></div>`;
}

export function viewHome(): Html {
  const q = fold(S.query.trim());
  let list = S.meetings;
  if (S.folderSel !== null) list = list.filter((m) => (folderOf(m)?.id ?? "") === S.folderSel);
  if (q) list = list.filter((m) => fold(m.title).includes(q) || fold(folderOf(m)?.name ?? "").includes(q));
  const f = selFolder();
  const title = f ? folderHead(f) : html`<h1 class="h1">${S.folderSel === "" ? tr("Unfiled") : tr("Meetings")}</h1>`;
  const head = html`${title}${f || S.folderSel !== null ? "" : html`${homeStats()}${modelsLaterBar()}${syncStoppedBar()}${updateBar()}`}`;
  if (f && !S.meetings.some((m) => m.folder === f.id)) {
    return html`<div class="page home">${head}<div class="list-empty"><h2>${tr("Empty folder")}</h2>
      <p>${tr("New recordings started here go into this folder. To move an existing meeting, open it and click the folder name under its title.")}</p>
      <button class="btn primary big" data-action="new"><span class="wdot"></span>${tr("New recording")}</button></div></div>`;
  }
  if (!S.meetings.length) {
    return html`<div class="page home">${head}<div class="list-empty"><h2>${tr("No meetings yet")}</h2>
      <p>${tr("Start recording before the meeting and stop when it ends. Then create the notes: a few minutes later you get a transcript and a summary.")}</p>
      <button class="btn primary big" data-action="new"><span class="wdot"></span>${tr("New recording")}</button></div></div>`;
  }
  if (!list.length) return html`<div class="page home">${head}<div class="list-empty">${tr("No matching meetings.")}</div></div>`;
  const groups: Html[] = [];
  let group = "";
  let rows: Html[] = [];
  const flush = () => {
    if (rows.length) groups.push(html`<div class="group"><div class="sec">${group}</div><div class="rows">${rows}</div></div>`);
    rows = [];
  };
  for (const m of list) {
    const g = dayLabel(m.createdAt);
    if (g !== group) {
      flush();
      group = g;
    }
    rows.push(
      html`<button class="row" data-action="open" data-id="${m.id}">
        <span class="ibox">${ICON.note}</span>
        <span class="txt"><span class="t">${m.title}</span><span class="s" data-sub="${m.id}">${rowSub(m)}</span></span>
        ${syncMark(m)}${rowPill(m)}
        <span class="time">${hhmm(m.createdAt)}</span>${ICON.chev}
      </button>`,
    );
  }
  flush();
  return html`<div class="page home">${head}${groups}</div>`;
}

/** The downloads were put off in the onboarding: no notes until they are here (home page, and a meeting waiting for them). */
export function modelsLaterBar(): Html {
  const bytes = S.st?.modelsLater;
  if (!bytes) return EMPTY;
  return html`<div class="tpl-note tpl-suggest" role="status">${ICON.info}<span class="grow">${tr("Creating notes needs the AI models ({size}). You can already record; the notes are made once they are downloaded.", { size: gb(bytes) })}</span><button class="btn primary" data-action="ensureModels">${tr("Download")}</button></div>`;
}

/** A newer version (app/update.ts): downloaded already = restart into it; otherwise open its page. Or put it aside. */
function updateBar(): Html {
  const u = S.st?.update;
  if (!u || u.restartAt) return EMPTY; // counting down: its own bar, on every page (shell.ts)
  const v = { app: S.st!.appName, version: u.version };
  // Main refuses too (app/update.ts restart).
  const working = !!(S.st!.recording || S.st!.busy || S.st!.processing || S.st!.queue.length);
  const text = !u.ready
    ? tr("{app} {version} is out.", v)
    : working
      ? tr("{app} {version} is ready. You can restart once the current meeting and its notes are done.", v)
      : tr("{app} {version} is ready. It is installed when you quit, or restart now.", v);
  const button = u.ready
    ? html`<button class="btn" data-action="installUpdate" ${working ? "disabled" : ""}>${tr("Restart now")}</button>`
    : html`<button class="btn" data-action="openUpdate">${tr("Download")}</button>`;
  return html`<div class="tpl-note tpl-suggest update-bar">${ICON.info}<span class="grow">${text}${u.notes ? ` ${u.notes}` : ""}</span>${button}<button class="btn icon" data-action="dismissUpdate" title="${tr("Later")}" aria-label="${tr("Later")}">${ICON.close}</button></div>`;
}

/** One line under the title of the full list: time recorded, open action items. */
function homeStats(): Html {
  if (!S.meetings.length) return EMPTY;
  const sec = S.meetings.reduce((a, m) => a + (m.durationSec || 0), 0);
  const open = S.meetings.reduce((a, m) => a + (m.todos ? m.todos.total - m.todos.done : 0), 0);
  const parts = [tr("{time} recorded", { time: minutes(sec) }), open ? tr("{n} open action items", { n: open }) : ""];
  return html`<p class="home-sum">${parts.filter(Boolean).join(" · ")}</p>`;
}

// ───────────────────────── new meeting ─────────────────────────

/**
 * "Ghi âm mới" (button, ⌘N, tray): record right away, into the folder open in the sidebar.
 * Title and folder are set on the live screen; its terms are the backend's business (main.ts startRecording).
 * The live screen opens as soon as main has the meeting (openStarted), not when the devices are open, over a second later.
 */
export async function startNew(): Promise<void> {
  if (S.st?.recording) return go({ view: "meeting", id: S.st.recording.id });
  if (S.st?.busy || S.starting) return;
  S.starting = true;
  S.opened = null;
  const from = S.route;
  renderMain(true);
  try {
    const folder = selFolder()?.id ?? "";
    const r = await B.start({ title: "", folder: folder || null });
    if (r.ok && r.id) {
      await loadMeetings();
      if (S.opened !== r.id) await go({ view: "meeting", id: r.id });
      return;
    }
    // Back to where it was pressed, unless the user has gone elsewhere.
    if (S.route.view === "meeting" && S.route.id === S.opened) await go(from);
    toast(S.st?.lastError ?? tr("Could not start recording: {error}", { error: r.error ?? tr("unknown error") }), 6000);
  } finally {
    S.starting = false;
    renderMain(true);
  }
}

/** Main has a meeting being recorded: the one startNew asked for opens, once (the user may leave it while the devices open). */
export function openStarted(): void {
  const id = S.st?.recording?.id;
  if (!S.starting || !id || S.opened === id) return;
  S.opened = id;
  void go({ view: "meeting", id });
}
