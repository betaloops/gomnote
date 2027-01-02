/** Shared state of the app window (one object, `S`), the bridge, small DOM helpers, theme. */
import type { Place } from "./marks.js";
import type { Player } from "./player.js";

export const B = window.bridge;

/** Off macOS: Ctrl instead of ⌘, no window buttons over the page (app.css). */
export const MAC = navigator.platform.startsWith("Mac");

/** The shortcut key of this system is down: ⌘ on macOS, Ctrl elsewhere (AltGr also reports Ctrl, with Alt). */
export const cmdKey = (e: KeyboardEvent): boolean => (MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey && !e.altKey);

export const $ = <T extends HTMLElement = HTMLElement>(sel: string, root: ParentNode = document) => root.querySelector(sel) as T | null;

export type Route = { view: "home" } | { view: "contacts" } | { view: "settings" } | { view: "meeting"; id: string };

export type Tab = "summary" | "notes" | "speakers";

export type Theme = "system" | "light" | "dark";

export type SetPane = "prefs" | "models" | "terms" | "templates" | "profile" | "sync";

export type Status = { kind: "ok" | "bad" | "busy"; text: string };

// Per-viewer conveniences only (theme, sidebar): localStorage may be missing.
export const pref = {
  get(k: string): string | null {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set(k: string, v: string): void {
    try {
      localStorage.setItem(k, v);
    } catch {
      /* ignore */
    }
  },
};

export function applyTheme(): void {
  if (S.theme === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = S.theme;
  void B.setTheme(S.theme); // the title bar, where the system draws one
}

/** Everything the views share and change. One object, so every module reads and writes the same values. */
export interface State {
  st: AppState | null;
  meetings: MeetingItem[];
  route: Route;
  /** Where "back" from settings goes. */
  before: Route;
  detail: MeetingDetail | null;
  tab: Tab;
  /** Meeting whose steps (after the notes are made) are open; null = all collapsed. */
  runOpen: string | null;
  /** Meeting whose context panel (transcript card) is open; null = all collapsed. */
  ctxOpen: string | null;
  query: string;
  /** Home list: folder shown (null = every meeting, "" = "Chưa phân loại", else a folder id). */
  folderSel: string | null;
  /** Sidebar: the "new folder" name field is open. */
  addingFolder: boolean;
  /** "Ghi âm mới" pressed, waiting for main to open the mic (one start at a time). */
  starting: boolean;
  /** The meeting startNew opened while its devices were still opening (home.ts openStarted). */
  opened: string | null;
  /** The meeting on screen is being read again after a change of state (app.ts): it is drawn then, not before. */
  reloading: boolean;
  renderedKey: string;
  /** Near-live transcript of the meeting being recorded. */
  liveSegs: Seg[];
  /** Real-time (Soniox): tentative text per track, shown dimmed after the final text. */
  livePartials: Record<string, { start: number; text: string }>;
  /** Transcript segment highlighted by the last timestamp click (its start, seconds). */
  activeAt: number | null;
  /** Transcript card search (null = closed). */
  txQuery: string | null;
  /** Meeting whose transcript column was opened, for that visit only: a meeting opens on its summary. Without a summary it is always open. */
  txFor: string | null;
  /**
   * What was said around a timestamp, shown beside it (peek.ts), null = none. `anchor`: that timestamp, the `nth` of the page;
   * `from` / `until`: start of its paragraph, end of the last one shown; `pinned`: clicked, so it stays; `played`: its button was used.
   */
  peek: {
    anchor: HTMLElement;
    nth: number;
    sec: number;
    from: number;
    until: number;
    pinned: boolean;
    played: boolean;
  } | null;
  /** The pointer rests: a peek opens at `what`, or closes (null). */
  peekTimer: { what: HTMLElement | null; id: number } | null;

  /** Settings view: loaded when opened; the key status line under the key field. */
  settings: AiSettings | null;
  /** Per cloud service: result of the last check of its key. */
  keyStatus: Partial<Record<KeyOwner, Status>>;
  /** The text service's model is being typed by hand ("Nhập tên khác…"). */
  customModel: boolean;
  /** The model a custom service is trying, by task. */
  customTrying: Partial<Record<"asr" | "llm", string>>;
  /** The form for the address and key of a custom service (ai-custom.ts); not in it = as it is, open only without an address. */
  customForm: Partial<Record<"asr" | "llm", Status>>;
  /** The model names it lists, once asked for. */
  customOffered: Partial<Record<"asr" | "llm", Promise<string[]>>>;
  /** AI models pane: cards of cloud services the user opened or closed; not in it = open while it needs connecting. */
  aiCards: Partial<Record<KeyOwner | "claude-code", boolean>>;
  /** Services whose key is being replaced. */
  keyEdit: Partial<Record<KeyOwner, boolean>>;
  /** What went wrong connecting Claude Code. */
  claudeStatus: Status | null;
  /** Why the last choice of a speech or text model failed. */
  aiError: { asr?: string; llm?: string };
  /** The dialog of a locked Pro feature (lock.ts), null = closed. */
  lockDlg: FeatureId | "pro" | null;
  /** The "Export PDF" dialog (pdf-dialog.ts) and its meeting, null = closed. */
  pdfDlg: { id: string } | null;
  /** Feedback being written (feedback.ts), null = none. Stays while its dialog is closed. */
  feedback: { kind: FeedbackKind; text: string; email: string } | null;
  /** The dialog that turns sync on or shows its code (sync.ts), null = closed. */
  syncDlg: {
    step: "intro" | "new-code" | "enter-code" | "start-over" | "show" | "deleted";
    busy: boolean;
    error: string | null;
    /** Said beside Copy and Save. */
    note: string;
    code: string;
    cloudFolder: string | null;
    /** Step "new-code": sync is on, this code is to replace the one there is. */
    replaces: boolean;
    /** "I have saved the code" is ticked. */
    saved: boolean;
    typed: string;
    /** Step "deleted": what can be restored. */
    deleted: DeletedMeeting[];
  } | null;
  /** Settings → Sync: the computers as the server last said (null = not known yet), why it did not answer, a question about
   * one of them under way, and the last time the server was asked (`n`: only the newest answer counts). */
  syncPc: { list: SyncComputer[] | null; error: string | null; busy: boolean; n: number; at: number };
  /** When the pass of sync under way began to have something to do (ms), 0 = nothing or not known. */
  syncBusyAt: number;
  setPane: SetPane;
  /** Cài đặt → Model AI: pushed by main while downloads run. */
  models: ModelsView | null;
  /** Result line of the last delete / choose on the Models pane. */
  modelsStatus: Status | null;
  /** Cài đặt → meeting detection being turned on: waiting for macOS's Automation questions. */
  webAsking: boolean;
  /** Hồ sơ pane: result line under the name field. */
  profileStatus: { kind: "ok" | "bad"; text: string } | null;
  aboutStatus: { kind: "ok" | "bad"; text: string } | null;
  /** "Việc cần làm" filter: owner key (todoOwner), "?" = no owner, "" = everyone. Reset per meeting. */
  todoWho: string;
  /** Owners of the shown action items (from the last markdown render), for the filter menu. */
  todoOwners: { key: string; label: string; n: number }[];
  /**
   * The summary line being edited (line-edit.ts), null = none. `kind`: that line's words, those of a heading, a new line below it, or a new
   * action item; `was`: the whole line; `from`: its words when opened; `me`: how "Tôi" is shown;
   * `sub`: under the line above, `wasSub` when opened; `saving`: on its way to main.
   */
  lineEdit: {
    id: string;
    kind: "text" | "heading" | "below" | "todo";
    line: number;
    was: string;
    from: string;
    text: string;
    me: { shown: string; raw: string } | null;
    sub: boolean;
    wasSub: boolean;
    saving: Promise<void> | null;
  } | null;
  /**
   * The LLM asked about one line (line-ask.ts), null = nothing. The card is below that line. `result` / `error`: neither = still
   * at work.
   */
  lineAsk: {
    id: string;
    line: number;
    was: string;
    ask: "check" | "shorten";
    result: LineProposal | null;
    error: string | null;
  } | null;
  /**
   * The grip of a line is pressed (line-drag.ts), null = no. `lines`: the summary when pressed; `on`: it moved, so this is a
   * drag; `over`: dropped or given up, the release is still to come; `to`: where it would go now. `what`: a line of the summary or of
   * "My notes" (its lines are numbered from 0).
   */
  lineDrag: {
    what: "summary" | "notes";
    id: string;
    line: number;
    lines: string[];
    from: { x: number; y: number };
    x: number;
    y: number;
    on: boolean;
    over: boolean;
    to: { line: number; side: "before" | "after" } | null;
  } | null;
  /** Goes up with every saved line: a meeting read before it has the summary from before. */
  summaryRev: number;
  /** A mouse button is down; `afterPress` waits for its click. */
  pressing: boolean;
  afterPress: (() => void)[];
  /** renderMain is replacing the page: a field that loses the cursor was not left. */
  drawing: boolean;
  /** An input method (Vietnamese typing) is putting a word together: the page is not redrawn under it. */
  composing: boolean;
  /** Transcript compared with another version of the note (index `with`); diff null while loading. */
  txCmp: { with: number; diff: TranscriptDiff | null; error?: string; at: number } | null;
  /** Mục "Thuật ngữ": loaded when opened, replaced by each edit's result. */
  terms: TermsView | null;
  /** Mục "Thuật ngữ": the "Đã bỏ qua" list is open. */
  termsIgnoredOpen: boolean;
  /** Mục "Thuật ngữ": the search typed (filters the library in place). */
  termsQuery: string;
  /** Mục "Mẫu tóm tắt": the template being edited (null = the list), as it was when opened (JSON: anything to lose?), its
   * structure version (sections added / removed: re-render; text typed is not), what stopped the last save (`at` = id of the
   * field, "" = the whole form), "Discard your changes?" shown, and the extra instructions unfolded. */
  tplEdit: TemplateDraft | null;
  tplRev: number;
  tplStatus: { text: string; at: string } | null;
  tplBase: string;
  tplLeaving: boolean;
  tplMore: boolean;
  /** Saved voices (name suggestions when naming a speaker; count in the sidebar). */
  voices: VoiceItem[];
  /** Danh bạ page: loaded when opened, replaced after each edit. */
  contacts: ContactItem[] | null;
  /** Danh bạ: the search typed. */
  contactsQuery: string;
  /** Speaker sample being played (never while recording: loopback would capture it). */
  playing: { audio: HTMLAudioElement; url: string; key: string } | null;
  theme: Theme;
  sideHidden: boolean;
  // ───────────────────────── my notes ─────────────────────────

  /** "Ghi chú của tôi" of the meeting shown: the text typed (source of truth while open) and its save state. */
  /** `saved`: the text on disk as far as this window knows; what is typed is compared with it. `saving`: a save is on its way. */
  notes: {
    id: string;
    text: string;
    saved: string;
    dirty: boolean;
    saving: Promise<void> | null;
    savedAt: number | null;
    failed: boolean;
  } | null;
  /** Goes up with every save: a meeting read before it has the text from before. */
  notesRev: number;
  /** What main was told about the cursor in "My notes" (undefined = nothing yet). */
  notesFocus: string | null | undefined;
  notesTimer: number;
  /**
   * "My notes" step by step, for undo: `list[at]` is the step shown; `shown`: the text it was last known to have (a word being
   * composed is no step yet); `typing`: when the last step began to be typed, so that more of it joins in.
   */
  notesUndo: { id: string; list: { text: string; at: Place }[]; at: number; shown: string; typing: number } | null;
  player: Player | null;
  /** Segment ids highlighted as being heard. */
  heard: Set<string>;
  /** Last time the user scrolled the transcript by hand: following the audio waits a few seconds after it. */
  userScrollAt: number;
  playerRaf: number;
  /** The transcript is gliding to a place (player.ts glide). */
  glideRaf: number;
  timingFor: MeetingDetail | null;
  segById: Map<string, Seg>;
  /** What the word highlight shows now ("<seg>:<word index>…"), and the paragraphs it is drawn on. */
  wordKey: string;
  wordEls: HTMLElement[];
  /** Someone spoke within the last 1.5s (either track). */
  lastSpeechAt: number;
  /** An audio export is running (one at a time). */
  exporting: boolean;
  /** Where the last click was: "play from here" starts at the word clicked. */
  lastClick: { x: number; y: number } | null;
  /** Shown when non-null. `info` = permissions (null while loading). */
  ob: {
    step: number;
    info: OnboardingInfo | null;
    /** A permission being asked / checked right now ("mic", "audio", "browsers"). */
    asking: string | null;
    /** Browser tab permission (optional), once asked in this onboarding. */
    browsers: BrowserAccess[] | null;
    /** The service picked as the text model; null = this computer, or nothing yet when it lacks the memory. */
    service: SetupService | null;
    /** The speech model picked; null until `info` is here. */
    speech: SetupSpeech | null;
    /** The services are listed, for a model that can run on this computer. */
    open: { speech: boolean; text: boolean };
  } | null;
  /** Name typed on the last step, kept across re-renders. */
  obName: string | undefined;
}

export const S: State = {
  st: null,
  meetings: [],
  route: { view: "home" },
  before: { view: "home" },
  detail: null,
  tab: "summary",
  runOpen: null,
  ctxOpen: null,
  query: "",
  folderSel: null,
  addingFolder: false,
  starting: false,
  opened: null,
  reloading: false,
  renderedKey: "",
  liveSegs: [],
  livePartials: {},
  activeAt: null,
  txQuery: null,
  txFor: null,
  peek: null,
  peekTimer: null,
  settings: null,
  keyStatus: {},
  customModel: false,
  customTrying: {},
  customForm: {},
  customOffered: {},
  aiCards: {},
  keyEdit: {},
  claudeStatus: null,
  aiError: {},
  lockDlg: null,
  pdfDlg: null,
  feedback: null,
  syncDlg: null,
  syncPc: { list: null, error: null, busy: false, n: 0, at: 0 },
  syncBusyAt: 0,
  setPane: "prefs",
  models: null,
  modelsStatus: null,
  webAsking: false,
  profileStatus: null,
  aboutStatus: null,
  todoWho: "",
  todoOwners: [],
  lineEdit: null,
  lineAsk: null,
  lineDrag: null,
  summaryRev: 0,
  pressing: false,
  afterPress: [],
  drawing: false,
  composing: false,
  txCmp: null,
  terms: null,
  termsIgnoredOpen: false,
  termsQuery: "",
  tplEdit: null,
  tplRev: 0,
  tplStatus: null,
  tplBase: "",
  tplLeaving: false,
  tplMore: false,
  voices: [],
  contacts: null,
  contactsQuery: "",
  playing: null,
  theme: (["light", "dark"].includes(pref.get("theme") ?? "") ? pref.get("theme") : "system") as Theme,
  sideHidden: pref.get("sideHidden") === "1",
  notes: null,
  notesRev: 0,
  notesFocus: undefined,
  notesTimer: 0,
  notesUndo: null,
  player: null,
  heard: new Set<string>(),
  userScrollAt: 0,
  playerRaf: 0,
  glideRaf: 0,
  timingFor: null,
  segById: new Map<string, Seg>(),
  wordKey: "",
  wordEls: [],
  lastSpeechAt: 0,
  exporting: false,
  lastClick: null,
  ob: null,
  obName: undefined,
};

/** DOM listeners and setup of this module; app.ts calls it once, in order. */
export function installState(): void {
  if (!MAC) document.documentElement.dataset.titlebar = "system";
  applyTheme();
}
