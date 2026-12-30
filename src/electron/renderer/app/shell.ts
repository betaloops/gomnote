/** Shell, sidebar and the main view switch (render / patch). */
import { $, S } from "./state.js";
import { EMPTY, html, setHtml, type Html } from "./html.js";
import { ICON, clock, folderOf, folders, selFolder, statusOf, tr } from "./ui.js";
import { rowSub, viewHome } from "./home.js";
import {
  holdNotes,
  keepNotes,
  notesIncoming,
  patchSteps,
  patchTopTitle,
  stageNote,
  tellNotesFocus,
  topMeeting,
  topTitle,
  viewMeeting,
} from "./meeting.js";
import { focusLine, lineCaret } from "./line-edit.js";
import { patchPlayer } from "./player.js";
import { patchLive } from "./live.js";
import { modelsKey } from "./ai-models.js";
import { syncPaneKey } from "./sync.js";
import { viewSettings } from "./settings.js";
import { termsKey } from "./terms.js";
import { tplKey } from "./tpl-edit.js";
import { contactsKey, viewContacts } from "./contacts.js";
import { ownModelText } from "./lock.js";
import { renderFoot } from "./profile-menu.js";

// ───────────────────────── shell + sidebar ─────────────────────────

function renderShell(): void {
  const app = $("#app")!;
  // Danh bạ sits in the sidebar like Home: same layout.
  const home = S.route.view === "home" || S.route.view === "contacts";
  app.classList.toggle("layout-home", home);
  app.classList.toggle("layout-full", !home);
  app.classList.toggle("side-hidden", home && S.sideHidden);
}

export function renderSidebar(): void {
  // A folder deleted (here or in another window) while shown: back to every meeting.
  if (S.folderSel && !selFolder()) S.folderSel = null;
  const counts = new Map<string, number>();
  for (const m of S.meetings) {
    const k = folderOf(m)?.id ?? "";
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const home = S.route.view === "home";
  const nav: Html[] = [
    html`<button class="nav-item home${home && S.folderSel === null ? " on" : ""}" data-action="home">${ICON.home}<span class="label">${tr("Home")}</span><span class="n">${S.meetings.length || ""}</span></button>`,
    html`<button class="nav-item contacts${S.route.view === "contacts" ? " on" : ""}" data-action="contacts">${ICON.voice}<span class="label">${tr("Contacts")}</span><span class="n">${S.voices.length || ""}</span></button>`,
  ];
  nav.push(
    html`<div class="nav-head"><span class="grow">${tr("Folders")}</span><button class="nav-add" data-action="addFolder" title="${tr("New folder")}" aria-label="${tr("New folder")}">${ICON.plus}</button></div>`,
  );
  // "Chưa phân loại" là mục cố định, luôn đứng đầu danh sách thư mục.
  nav.push(
    html`<button class="nav-item folder${home && S.folderSel === "" ? " on" : ""}" data-action="folder" data-id="">${ICON.folder}<span class="label">${tr("Unfiled")}</span><span class="n">${
      counts.get("") || ""
    }</span></button>`,
  );
  for (const f of folders()) {
    nav.push(
      html`<button class="nav-item folder${home && S.folderSel === f.id ? " on" : ""}" data-action="folder" data-id="${f.id}">${ICON.folder}<span class="label">${f.name}</span><span class="n">${counts.get(f.id) || ""}</span></button>`,
    );
  }
  if (S.addingFolder) {
    nav.push(
      html`<div class="nav-new"><input id="newFolderName" class="input" placeholder="${tr("Folder name, e.g. Weekly meetings")}" maxlength="60" spellcheck="false"></div>`,
    );
  } else if (!folders().length) {
    nav.push(
      html`<button class="nav-item ghost" data-action="addFolder">${ICON.plus}<span class="label">${tr("New folder")}</span></button>`,
    );
  }
  // Rebuilding the nav must not lose a folder name being typed.
  const typing = $<HTMLInputElement>("#newFolderName");
  const draft = typing?.value ?? "";
  const focused = !!typing && document.activeElement === typing;
  setHtml($("#nav")!, html`${nav}`);
  const input = $<HTMLInputElement>("#newFolderName");
  if (input) {
    input.value = draft;
    if (focused || !typing) input.focus();
  }
  renderFoot();
}

/** Cheap per-second refresh of everything that shows the recording clock. */
export function tick(): void {
  patchSteps(); // the running step's time
  if (!S.st?.recording) return;
  const t = clock((Date.now() - S.st.recording.startedAt) / 1000);
  const top = document.querySelector("[data-rec-top]");
  if (top) top.textContent = recTop(t);
  const row = document.querySelector(`[data-sub="${CSS.escape(S.st.recording.id)}"]`);
  const m = S.meetings.find((x) => x.id === S.st!.recording!.id);
  if (row && m) row.textContent = rowSub(m);
  const timer = $("#timer");
  if (timer) timer.textContent = t;
}

/** The app is about to restart by itself (app/update.ts): on every page, with the seconds left. */
export function renderRestartBar(): void {
  const bar = $("#restartBar")!;
  const u = S.st?.update;
  bar.hidden = !u?.restartAt;
  if (!u?.restartAt) {
    setHtml(bar, EMPTY);
    return;
  }
  if (!bar.firstElementChild)
    setHtml(
      bar,
      html`<span id="restartIn"></span><button data-action="installUpdate">${tr("Restart now")}</button><button data-action="dismissUpdate">${tr("Cancel")}</button>`,
    );
  $("#restartIn")!.textContent = tr("Restarting in {s} s to update to {version}", {
    s: Math.max(0, Math.ceil((u.restartAt - Date.now()) / 1000)),
    version: u.version,
  });
}

// ───────────────────────── main views ─────────────────────────

function viewKey(): string {
  if (S.route.view === "contacts") return `contacts:${S.sideHidden}:${S.st?.recording?.id ?? ""}:${S.st?.busy ?? ""}:${contactsKey()}`;
  if (S.route.view === "settings")
    return `settings:${S.setPane}:${JSON.stringify(S.st?.account ?? null)}:${JSON.stringify(S.st?.features ?? null)}:${JSON.stringify(S.st?.sync ?? null)}:${S.theme}:${JSON.stringify(S.profileStatus)}:${S.st?.profileName ?? ""}:${JSON.stringify(S.aboutStatus)}:${S.st?.profileAbout ?? ""}:${JSON.stringify(S.settings)}:${JSON.stringify(S.st?.meetingDetect ?? null)}:${JSON.stringify(S.st?.general ?? null)}:${S.webAsking}:${modelsKey()}:${S.setPane === "terms" ? termsKey() : ""}:${S.setPane === "templates" ? tplKey() : ""}:${S.setPane === "sync" ? syncPaneKey() : ""}:${S.st?.termsPending ?? 0}`;
  if (S.route.view === "home")
    return `home:${S.st?.modelsLater ?? 0}:${S.st?.update ? `${S.st.update.version}/${S.st.update.ready}/${S.st.update.restartAt}/${S.st.busy ?? ""}` : ""}:${S.st?.sync?.stopped ? `${S.st.sync.stopped}/${S.st.account?.state}` : ""}:${S.folderSel}:${JSON.stringify(folders())}:${S.query}:${S.sideHidden}:${S.st?.recording?.id ?? ""}:${S.st?.processing?.id ?? ""}:${S.st?.queue.join() ?? ""}:${S.meetings
      .map(
        (m) =>
          `${m.id}/${m.status}/${m.title}/${m.hasNote}/${m.todos?.done ?? ""}/${m.todos?.total ?? ""}/${m.folder}/${m.sync}/${m.localOnly}`,
      )
      .join("|")}`;
  const s = S.detail ? statusOf(S.detail) : "loading";
  return `m:${S.route.id}:${s}:${s === "queued" ? (S.st?.modelsLater ?? 0) : ""}:${S.tab}:${S.todoWho}:${S.detail?.folder}:${S.detail?.template}:${S.detail?.fitting.join() ?? ""}:${S.detail?.autoTemplate}:${JSON.stringify(S.detail?.templateSuggest ?? null)}:${JSON.stringify(S.st?.templates ?? [])}:${JSON.stringify(folders())}:${S.st?.profileName ?? ""}:${S.detail?.title}:${S.detail?.summary ?? ""}:${S.detail?.segments.length ?? 0}:${JSON.stringify(S.detail?.speakers ?? [])}:${S.st?.recording?.id ?? ""}:${S.detail?.canContinue}:${S.detail?.durationSec}:${S.st?.recording?.warnings.join(",") ?? ""}:${S.st?.busy ?? ""}:${S.detail?.status}:${liveKey()}:${S.playing?.key ?? ""}:${S.runOpen === S.route.id}:${S.ctxOpen === S.route.id}:${S.detail?.run?.endedAt ?? ""}:${JSON.stringify(S.detail?.context ?? null)}:${S.detail ? syncKey(S.detail) : ""}`;
}

/** What sync changes on a meeting's page: its mark and menu, notes typed elsewhere, versions, where the recording is. */
const syncKey = (d: MeetingDetail) =>
  `${d.sync}/${d.localOnly}/${d.canKeep}/${d.recordedOn}/${d.audio.length}/${d.summaries.length}/${d.activeSummary}/${S.st?.sync?.state}/${S.st?.features?.sync}/${notesIncoming(d) ? d.myNotes.length : ""}`;

/** "trên máy" for a local engine, "<name> (đám mây)" for a cloud one. Never hard-code either. */
export function asrWhere(a: AsrView | undefined): string {
  const x = a ?? S.st?.asr;
  return x?.cloud ? tr("{name} (cloud)", { name: x.name }) : tr("on-device");
}

/** The note's engine label (pipeline `engine.label`) as text: "Whisper large-v3 chạy trên máy", "Soniox stt-async-v6 (đám mây)". */
export function asrModelText(label: string): string {
  const [id, rest = ""] = label.split(/:(.*)/s);
  if (id === "whisper-local") return tr("Whisper {model} (on-device)", { model: rest });
  if (id === "soniox") return tr("{name} (cloud)", { name: `Soniox ${rest}` });
  if (id === "hosted") return tr("{name} (cloud)", { name: ownModelText("speech", label) });
  if (id === "openai-compatible")
    return /@(localhost|127\.[\d.]+|\[::1\])(:\d+)?$/.test(rest)
      ? tr("{model} (on-device)", { model: rest })
      : tr("{name} (cloud)", { name: rest });
  return label;
}

function liveKey(): string {
  const l = S.st?.recording?.live;
  if (!l) return "";
  const lag = l.latencyMs !== undefined ? Math.round(l.latencyMs / 10_000) : -1;
  // Term suggestions (app/live-terms.ts): a used or skipped one must leave the screen at once.
  const terms = (S.st?.recording?.termHints ?? []).map((h) => `${h.key}/${h.count}/${h.inNotes}`).join(",");
  // The context line follows the guess, the pick and the prompt sent.
  const r = S.st?.recording;
  const added = (r?.termsAdded ?? []).map((h) => h.key).join(",");
  const context = `${r?.context?.state ?? ""}/${r?.context?.reason ?? ""}/${r?.context?.tries ?? 0}/${r?.aboutAuto ? 1 : 0}/${r?.about ?? ""}/${JSON.stringify(r?.aboutOptions ?? [])}`;
  return `${l.mode}:${l.reason ?? ""}:${l.recoversAt ?? ""}:${lag}:${l.asr?.name ?? ""}:${terms}:${added}:${context}:${r?.prompt ?? ""}`;
}

export function renderMain(force = false): void {
  const key = viewKey();
  if (!force && key === S.renderedKey) {
    patchMain();
    return;
  }
  // A line of the summary is being typed or dragged: what changed by itself waits until it is saved.
  // So is a page under a word an input method is composing.
  if (
    !force &&
    ((S.lineEdit && $("#lineEditor")) || S.lineDrag?.on || S.composing) &&
    $("#view")!.dataset.route === JSON.stringify(S.route)
  ) {
    patchMain();
    return;
  }
  S.renderedKey = key;
  renderShell();
  const v = $("#view")!;
  const top = $("#topbar")!;
  // Keep the doc's scroll position across re-renders of the same meeting (status ticks).
  const docScroll = $(".doc")?.scrollTop ?? 0;
  const txScroll = $("#txBody")?.scrollTop ?? 0;
  // Settings: the pane scrolls in its own box; another pane starts at the top.
  const pane = $(".set-body");
  const paneScroll = pane?.dataset.pane === S.setPane ? pane.scrollTop : 0;
  const same = v.dataset.route === JSON.stringify(S.route);
  v.dataset.route = JSON.stringify(S.route);
  if (!same) v.scrollTop = 0;
  if (S.route.view === "home") {
    setHtml(top, topHome());
    setHtml(v, viewHome());
  } else if (S.route.view === "contacts") {
    setHtml(top, topHome());
    const typing = same && !force ? keepTyping() : null;
    setHtml(v, viewContacts());
    typing?.();
  } else if (S.route.view === "meeting") {
    setHtml(top, S.detail ? html`${topMeeting(S.detail)}${topTitle(S.detail)}` : "");
    if (!(S.detail && same && patchLive(S.detail))) {
      const keep = holdNotes();
      const caret = lineCaret();
      S.drawing = true;
      setHtml(v, S.detail ? viewMeeting(S.detail) : "");
      S.drawing = false;
      keepNotes(keep);
      if (caret !== null) focusLine(caret);
    }
  } else {
    setHtml(top, "");
    const restore = same ? keepDrafts() : null;
    const typing = same && !force ? keepTyping() : null;
    setHtml(v, viewSettings());
    restore?.();
    typing?.();
  }
  if (same) {
    const d = $(".doc");
    if (d) d.scrollTop = docScroll;
    const t = $("#txBody");
    if (t) t.scrollTop = txScroll;
    const p = $(".set-body");
    if (p) p.scrollTop = paneScroll;
  } else {
    const t = $("#txBody");
    if (t && S.st?.recording && S.route.view === "meeting" && S.route.id === S.st.recording.id) t.scrollTop = t.scrollHeight;
  }
  patchMain();
}

const DRAFTS = [
  "#profileName",
  "#profileAbout",
  "#key-soniox",
  "#key-anthropic",
  "#key-openai",
  "#customModel",
  ...["asr", "llm"].flatMap((task) => [`#customUrl-${task}`, `#customKey-${task}`]),
];
type Field = HTMLInputElement | HTMLTextAreaElement;

/** Settings: text typed but not saved outlives a re-render (the account's answer or a download can come at any time). */
function keepDrafts(): () => void {
  const kept = DRAFTS.flatMap((id) => {
    const f = $<Field>(id);
    if (!f) return [];
    const focus = f === document.activeElement ? ([f.selectionStart, f.selectionEnd] as const) : null;
    return [{ id, text: f.value === f.defaultValue ? null : f.value, focus }];
  });
  return () => {
    for (const k of kept) {
      const f = $<Field>(k.id);
      if (!f) continue;
      if (k.text !== null) f.value = k.text;
      if (k.focus) {
        f.focus();
        f.setSelectionRange(...k.focus);
      }
    }
  };
}

/** The field with the cursor, when the list around it changes by itself (synced from another computer). */
function keepTyping(): () => void {
  const f = document.activeElement;
  if (!(f instanceof HTMLInputElement || f instanceof HTMLTextAreaElement) || !f.closest("#view") || f.closest(".tpl-form"))
    return () => {};
  const who = (x: Field) => JSON.stringify([x.id, x.name, { ...x.dataset }]);
  const [me, text, from, to] = [who(f), f.value === f.defaultValue ? null : f.value, f.selectionStart, f.selectionEnd];
  f.value = f.defaultValue; // a field taken away counts as left, and would be saved half typed
  return () => {
    const now = [...document.querySelectorAll<Field>("#view input, #view textarea")].find((x) => who(x) === me);
    if (!now) return;
    if (text !== null) now.value = text;
    now.focus();
    if (from !== null) now.setSelectionRange(from, to);
  };
}

/** That field was saved: show what was saved, not the text as typed. */
export function dropDraft(id: string, saved: string): void {
  const f = $<Field>(id);
  if (f) f.value = f.defaultValue = saved;
}

/** In-place updates that must not rebuild the DOM (timer, stage text). */
function patchMain(): void {
  tellNotesFocus(); // the box may have gone with the last render
  tick();
  patchSteps();
  patchTopTitle();
  const note = $("#stageNote");
  if (note) note.textContent = stageNote();
  patchPlayer(); // a re-render dropped the word highlight's text nodes
}

/** Nút trên top khi đang ghi: chỗ duy nhất ngoài màn hình ghi có đồng hồ (sidebar không còn mục "đang ghi"). */
function recTop(time: string): string {
  return tr("Recording · {time}", { time });
}

/** No title here: the page has its own. */
function topHome(): Html {
  const rec = S.st?.recording;
  return html`${S.sideHidden ? html`<button class="icon-btn" data-action="toggleSidebar" title="${tr("Show sidebar")}" aria-label="${tr("Show sidebar")}">${ICON.side}</button>` : ""}
    <span class="grow"></span>
    ${
      rec
        ? html`<button class="btn big" data-action="open" data-id="${rec.id}"><span class="rec-dot"></span><span data-rec-top>${recTop(clock((Date.now() - rec.startedAt) / 1000))}</span></button>`
        : html`<button class="btn primary big" data-action="new" title="${tr("Start recording now (⌘N)")}" ${S.st?.busy || S.starting ? "disabled" : ""}><span class="wdot"></span>${
            S.st?.busy === "starting" ? tr("Opening the mic…") : tr("New recording")
          }</button>`
    }`;
}
