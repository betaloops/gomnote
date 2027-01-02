/**
 * The IPC contract between main and the renderer windows: one place for every call's channel,
 * arguments and result, and every event main pushes.
 *
 * - main registers handlers through ipc/main.ts, typed by IpcMethods (and arguments validated at run time);
 * - the preload builds `window.bridge` from IPC_CHANNELS, which it gets from main at start (a sandboxed
 *   preload cannot import this file);
 * - renderer scripts see `Bridge` through globals.d.ts.
 * Adding a call = one entry in IpcMethods + IPC_CHANNELS + its argument schema in ipc/main.ts; the
 * compiler points at whatever is missing.
 *
 * No imports but view types: the renderer scripts' program includes this file.
 */
import type {
  AiSettings,
  ApiProviderId,
  AsrEngineId,
  AppState,
  BrowserAccess,
  FeatureId,
  FeedbackKind,
  Folder,
  LangPref,
  LineProposal,
  LivePartial,
  MeetingDetail,
  GeneralSwitch,
  MeetingDetectState,
  MeetingItem,
  MicAccess,
  KeyOwner,
  MeetingLanguage,
  SummaryLanguage,
  ModelsView,
  Msg,
  Nav,
  OnboardingInfo,
  PdfParts,
  PromptAction,
  PromptView,
  Provider,
  Result,
  Seg,
  SetupChoice,
  SystemAudioAccess,
  TemplateDraft,
  TermsView,
  SummaryEdit,
  TranscriptDiff,
  VoiceItem,
  ContactItem,
  DeletedMeeting,
  SyncComputer,
  SyncKind,
  SyncStep,
} from "./views.js";

type M<A extends unknown[], R> = { args: A; ret: R };
type WithSettings = { ok: boolean; error?: string; settings: AiSettings };
/** An edit of mục "Thuật ngữ"; `terms` = the view after it (missing only when the library cannot be read). */
type WithTerms = { ok: boolean; error?: string; terms?: TermsView };

/** Calls from a renderer to main (ipcRenderer.invoke). Method name = `window.bridge.<name>`. */
export interface IpcMethods {
  // app state, live transcript
  getState: M<[], AppState>;
  getLive: M<[], Seg[]>;
  getPartials: M<[], Record<string, { start: number; text: string }>>;
  // recording
  start: M<[o: { title: string; folder: string | null }], { ok: boolean; id?: string; error?: string }>;
  stop: M<[], unknown>;
  /** Record on into a stopped meeting that has no notes yet. */
  continueRecording: M<[id: string], { ok: boolean; id?: string; error?: string }>;
  // meetings
  listMeetings: M<[], MeetingItem[]>;
  getMeeting: M<[id: string], MeetingDetail | null>;
  /** First notes, or "Tạo lại ghi chú" (transcribe again) when the meeting has a note; asks first. */
  process: M<[id: string, template?: string], boolean>;
  /** "Tóm tắt lại": only the summary, from the note's transcript; asks first. */
  resummarize: M<[id: string, template?: string], boolean>;
  rename: M<[id: string, title: string], boolean>;
  /** `was`: the text the edit started from. Gives what was saved: more than `text` when another computer's edit came in between. */
  saveNotes: M<[id: string, text: string, was: string], string>;
  /** The cursor is in that meeting's "My notes" (null = in none): what comes from other computers waits. */
  notesFocus: M<[id: string | null], void>;
  /** Recording: the guessed context `index` (-1 = none of them) heads the whisper prompt of the next live chunk. */
  chooseAbout: M<[id: string, index: number], Result>;
  trash: M<[id: string], boolean>;
  /** "Keep only on this computer" (asks first when the server has it) / "Sync this meeting". */
  setLocalOnly: M<[id: string, on: boolean], Result & { canceled?: boolean }>;
  /** Several people share the mic. With notes, asks and makes them again; `canceled`: the user said no. */
  setSharedMic: M<[id: string, on: boolean], Result & { canceled?: boolean }>;
  /** Deleted in the last 30 days, newest first. */
  deletedMeetings: M<[], DeletedMeeting[]>;
  restoreMeeting: M<[uid: string], Result>;
  /** The meetings here that belong to another account: sync them with this one after all. */
  syncOthers: M<[], void>;
  setFolder: M<[id: string, folder: string | null], Result>;
  /** The meeting's summary template (null = its folder's, else general); the next notes / "Tóm tắt lại" use it. */
  setTemplate: M<[id: string, template: string | null], Result>;
  openNote: M<[id: string], unknown>;
  reveal: M<[id: string], unknown>;
  openLog: M<[id: string], unknown>;
  nameSpeaker: M<[id: string, speakerId: string, name: string], Result>;
  /** `text`: the item as shown, in case lines moved meanwhile. */
  setTodo: M<[id: string, index: number, done: boolean, text: string], Result>;
  /** One line of the summary; returns the summary as saved, `to` = the section a converted or moved line went to. */
  editSummary: M<[id: string, edit: SummaryEdit], Result & { summary?: string; to?: string }>;
  /** Takes back the last editSummary. */
  undoSummary: M<[id: string], Result & { summary?: string }>;
  /** Asks the LLM about one line of the summary; changes nothing. A new question ends the one before it (`canceled`). */
  askLine: M<
    [id: string, at: { line: number; was: string }, ask: "check" | "shorten"],
    { ok: true; proposal: LineProposal } | { ok: false; error: string; canceled?: boolean }
  >;
  cancelAskLine: M<[], void>;
  selectSummary: M<[id: string, index: number], Result>;
  compare: M<[id: string, other: number], Result & { diff?: TranscriptDiff }>;
  speakerClip: M<[id: string, speakerId: string], Uint8Array<ArrayBuffer> | null>;
  exportAudio: M<[id: string], { ok: boolean; canceled?: boolean; error?: string; path?: string }>;
  /** Asks where to save, then writes the parts chosen as a PDF. */
  exportPdf: M<[id: string, parts: PdfParts], { ok: boolean; canceled?: boolean; error?: string; path?: string }>;
  // folders
  createFolder: M<[name: string], Result & { folder?: Folder }>;
  renameFolder: M<[id: string, name: string], Result>;
  /** The folder's default summary template (null = general). */
  setFolderTemplate: M<[id: string, template: string | null], Result>;
  /** Close the meeting's template suggestion (MeetingItem.templateSuggest). */
  dismissTemplateSuggest: M<[id: string], Result>;
  deleteFolder: M<[id: string], boolean>;
  // the user's own summary templates (Cài đặt → Mẫu tóm tắt)
  /** A template to edit (a built-in keeps its id: the user's version replaces it), or with `copy` the start of a new one (id null). */
  getTemplate: M<[id: string, copy?: boolean], TemplateDraft | null>;
  /** Save from the editor (draft.id null = new); error = what to show next to the form. */
  saveTemplate: M<[draft: TemplateDraft], Result & { id?: string }>;
  /** Asks first; for an edited built-in: back to the app's version. false = cancelled or not found. */
  deleteTemplate: M<[id: string], boolean>;
  // voices
  listVoices: M<[], VoiceItem[]>;
  deleteVoice: M<[id: string], boolean>;
  // contacts (Danh bạ = saved voices with a name and title)
  listContacts: M<[], ContactItem[]>;
  /** The newest voice sample of a contact and the meeting it is from; null = none left, or recording. */
  contactClip: M<[id: string], { bytes: Uint8Array<ArrayBuffer>; title: string; createdAt: string } | null>;
  /** `renamed`: notes whose speaker name changed with it. */
  editContact: M<[id: string, patch: { name?: string; title?: string }], Result & { renamed?: number }>;
  // terms (mục "Thuật ngữ")
  getTerms: M<[], TermsView>;
  addTerm: M<[term: string], WithTerms>;
  removeTerm: M<[term: string], WithTerms>;
  /** A suggested term (queue `key`) into the library, spelled `term`. */
  acceptTerm: M<[key: string, term: string], WithTerms>;
  dismissTerm: M<[key: string, term: string], WithTerms>;
  confirmTermVariant: M<[key: string, term: string, like: string], WithTerms>;
  useLiveTerm: M<[key: string], Result>;
  dismissLiveTerm: M<[key: string], Result>;
  /** "Không phải": a term added without asking, out of the meeting again. */
  rejectLiveTerm: M<[key: string], Result>;
  laterLiveTerm: M<[key: string], Result>;
  unignoreTerm: M<[term: string], WithTerms>;
  copy: M<[text: string], unknown>;
  // settings
  getSettings: M<[], AiSettings>;
  setProvider: M<[p: Provider], AiSettings>;
  setKey: M<[p: ApiProviderId, k: string | null], WithSettings>;
  testKey: M<[p: ApiProviderId], WithSettings>;
  /** Check a typed key with its service, and save it only if it works. */
  connectKey: M<[p: KeyOwner, k: string], WithSettings>;
  /** The same with what is in the clipboard. */
  pasteKey: M<[p: KeyOwner], WithSettings>;
  /** Where to get a key, in the browser. */
  openKeySite: M<[p: KeyOwner], void>;
  setModel: M<[p: ApiProviderId, m: string], WithSettings>;
  /** Model `claude --model` takes (config llm.claudeCode.model). */
  setClaudeCodeModel: M<[m: string], WithSettings>;
  /** Version of the project's own models (config llm.cloud.model, asr.hosted.model); refused without Pro. */
  setCloudModel: M<[kind: "text" | "speech", m: string], WithSettings>;
  /** "Custom" (config llm.custom, asr.cloud): address and key, saved when the service answers. An empty key keeps the one of the same address. */
  connectCustom: M<[kind: "text" | "speech", c: { baseUrl: string; key: string }], WithSettings>;
  /** A new name is saved when the model answers a short question, or listens to a short tone. */
  setCustomModel: M<[kind: "text" | "speech", m: string], WithSettings>;
  /** The names the service lists. */
  customModels: M<[kind: "text" | "speech"], string[]>;
  removeCustom: M<[kind: "text" | "speech"], WithSettings>;
  /** Claude Code's install guide, in the browser. */
  openClaudeCodeSetup: M<[], void>;
  setAsrEngine: M<[e: AsrEngineId], AiSettings>;
  /** Language of new meetings (config asr.language). */
  setMeetingLanguage: M<[l: MeetingLanguage], AiSettings>;
  setSummaryLanguage: M<[l: SummaryLanguage], AiSettings>;
  setProfileName: M<[n: string], { ok: boolean; error?: string; name: string }>;
  setProfileAbout: M<[a: string], { ok: boolean; error?: string; about: string }>;
  setMeetingDetect: M<[on: boolean], MeetingDetectState>;
  setGeneral: M<[key: GeneralSwitch, on: boolean], Result>;
  setLanguage: M<[l: LangPref], void>;
  setTheme: M<[t: "system" | "light" | "dark"], void>;
  setSonioxKey: M<[k: string | null], WithSettings>;
  testSonioxKey: M<[], Result>;
  // models (Cài đặt → Model AI)
  listModels: M<[], ModelsView>;
  downloadModel: M<[id: string], ModelsView>;
  cancelDownload: M<[id: string], ModelsView>;
  deleteModel: M<[id: string], Result & { models: ModelsView }>;
  selectModel: M<[kind: "whisper" | "llm", id: string], Result & { models: ModelsView; settings: AiSettings }>;
  revealModels: M<[], void>;
  /** Line up the models this setup needs (onboarding; "Try again" after a failure). */
  ensureModels: M<[], ModelsView>;
  /** Onboarding: what to download (null = what suits this computer), now or later. */
  setUpModels: M<[choice: SetupChoice | null, start: boolean], ModelsView>;
  // meeting-detection popup window only
  promptAnswer: M<[action: PromptAction], void>;
  /** The popup measured itself: shrink the window to the bar it drew (src/electron/renderer/prompt.ts). */
  promptSize: M<[width: number, height: number], void>;
  // onboarding
  onboardingInfo: M<[], OnboardingInfo>;
  askMic: M<[], MicAccess>;
  openPrivacy: M<[pane: "mic" | "audio" | "automation"], void>;
  probeSystemAudio: M<[], SystemAudioAccess>;
  askBrowsers: M<[], BrowserAccess[]>;
  finishOnboarding: M<[], void>;
  // newer version (app/update.ts)
  openUpdate: M<[], void>;
  installUpdate: M<[], void>;
  dismissUpdate: M<[], void>;
  // account (app/account.ts); the outcome is in AppState.account
  signIn: M<[], void>;
  cancelSignIn: M<[], void>;
  /** The popup after a sign-in was shown. */
  greeted: M<[], void>;
  signOut: M<[], void>;
  openUpgrade: M<[feature: FeatureId | null], void>;
  /** The privacy page, in the browser. */
  openPrivacyPage: M<[], void>;
  /** `error`: what to tell the user; none = sent. */
  sendFeedback: M<[f: { kind: FeedbackKind; text: string; email: string }], Result>;
  /** The question after signing in was shown. */
  syncAsked: M<[], void>;
  /** The notice on Home that sync has stopped was closed. */
  syncDismiss: M<[], void>;
  /** What this computer syncs. */
  setSyncKind: M<[kind: SyncKind, on: boolean], void>;
  syncStart: M<[], SyncStep>;
  syncConfirm: M<[], SyncStep>;
  syncEnter: M<[code: string], SyncStep>;
  syncStartOver: M<[], SyncStep>;
  syncCancel: M<[], void>;
  /** The recovery code, to show it; null = not set up. */
  /** `fresh`: asks the server first, the code may have been changed on another computer. */
  syncCode: M<[fresh: boolean], string | null>;
  /** A new code to save; then syncConfirm. */
  syncChangeCode: M<[], SyncStep>;
  /** The computers that sync, this one first. */
  syncComputers: M<[], { computers: SyncComputer[]; error: string | null }>;
  /** These three ask first. */
  syncRemove: M<[id: string, name: string], Result>;
  syncTurnOff: M<[], Result>;
  syncDeleteAll: M<[], Result>;
  /** Asks where, then writes the code to a text file. */
  saveSyncCode: M<[], Result>;
}

export type IpcMethod = keyof IpcMethods;

/** Channel of each call. Kept stable: they are what main and the preload agree on. */
export const IPC_CHANNELS = {
  getState: "app:state",
  getLive: "live:get",
  getPartials: "live:partials",
  start: "rec:start",
  stop: "rec:stop",
  continueRecording: "rec:continue",
  listMeetings: "meetings:list",
  getMeeting: "meetings:get",
  process: "meetings:process",
  resummarize: "meetings:resummarize",
  rename: "meetings:rename",
  saveNotes: "meetings:saveNotes",
  notesFocus: "meetings:notesFocus",
  chooseAbout: "meetings:chooseAbout",
  trash: "meetings:trash",
  setLocalOnly: "meetings:setLocalOnly",
  setSharedMic: "meetings:setSharedMic",
  deletedMeetings: "meetings:deleted",
  restoreMeeting: "meetings:restore",
  syncOthers: "meetings:syncOthers",
  setFolder: "meetings:setFolder",
  setTemplate: "meetings:setTemplate",
  openNote: "meetings:openNote",
  reveal: "meetings:reveal",
  openLog: "meetings:openLog",
  nameSpeaker: "meetings:nameSpeaker",
  setTodo: "meetings:setTodo",
  editSummary: "meetings:editSummary",
  undoSummary: "meetings:undoSummary",
  askLine: "meetings:askLine",
  cancelAskLine: "meetings:cancelAskLine",
  selectSummary: "meetings:selectSummary",
  compare: "meetings:compare",
  speakerClip: "meetings:speakerClip",
  exportAudio: "meetings:exportAudio",
  exportPdf: "meetings:exportPdf",
  createFolder: "folders:create",
  renameFolder: "folders:rename",
  setFolderTemplate: "folders:setTemplate",
  dismissTemplateSuggest: "meetings:dismissTemplateSuggest",
  deleteFolder: "folders:delete",
  getTemplate: "templates:get",
  saveTemplate: "templates:save",
  deleteTemplate: "templates:delete",
  listVoices: "voices:list",
  deleteVoice: "voices:delete",
  listContacts: "contacts:list",
  contactClip: "contacts:clip",
  editContact: "contacts:edit",
  getTerms: "terms:get",
  addTerm: "terms:add",
  removeTerm: "terms:remove",
  acceptTerm: "terms:accept",
  dismissTerm: "terms:dismiss",
  useLiveTerm: "terms:useLive",
  dismissLiveTerm: "terms:dismissLive",
  rejectLiveTerm: "terms:rejectLive",
  laterLiveTerm: "terms:laterLive",
  confirmTermVariant: "terms:variant",
  unignoreTerm: "terms:unignore",
  copy: "app:copy",
  getSettings: "settings:get",
  setProvider: "settings:setProvider",
  setKey: "settings:setKey",
  testKey: "settings:testKey",
  connectKey: "settings:connectKey",
  pasteKey: "settings:pasteKey",
  openKeySite: "settings:openKeySite",
  setModel: "settings:setModel",
  setClaudeCodeModel: "settings:setClaudeCodeModel",
  setCloudModel: "settings:setCloudModel",
  connectCustom: "settings:connectCustom",
  setCustomModel: "settings:setCustomModel",
  customModels: "settings:customModels",
  removeCustom: "settings:removeCustom",
  openClaudeCodeSetup: "settings:openClaudeCodeSetup",
  setAsrEngine: "settings:setAsrEngine",
  setMeetingLanguage: "settings:setMeetingLanguage",
  setSummaryLanguage: "settings:setSummaryLanguage",
  setProfileName: "settings:setProfileName",
  setProfileAbout: "settings:setProfileAbout",
  setMeetingDetect: "settings:setMeetingDetect",
  setGeneral: "settings:setGeneral",
  setLanguage: "settings:setLanguage",
  setTheme: "settings:setTheme",
  setSonioxKey: "settings:setSonioxKey",
  testSonioxKey: "settings:testSonioxKey",
  listModels: "models:list",
  downloadModel: "models:download",
  cancelDownload: "models:cancel",
  deleteModel: "models:delete",
  selectModel: "models:select",
  revealModels: "models:reveal",
  ensureModels: "models:ensure",
  setUpModels: "models:setUp",
  promptAnswer: "prompt:answer",
  promptSize: "prompt:size",
  onboardingInfo: "onboarding:info",
  askMic: "onboarding:askMic",
  openPrivacy: "onboarding:openPrivacy",
  probeSystemAudio: "onboarding:probeAudio",
  askBrowsers: "onboarding:askBrowsers",
  finishOnboarding: "onboarding:finish",
  openUpdate: "update:open",
  installUpdate: "update:install",
  dismissUpdate: "update:dismiss",
  signIn: "account:signIn",
  cancelSignIn: "account:cancelSignIn",
  greeted: "account:greeted",
  signOut: "account:signOut",
  openUpgrade: "account:openUpgrade",
  openPrivacyPage: "account:openPrivacyPage",
  sendFeedback: "feedback:send",
  syncAsked: "sync:asked",
  syncDismiss: "sync:dismiss",
  setSyncKind: "sync:setKind",
  syncStart: "sync:start",
  syncConfirm: "sync:confirm",
  syncEnter: "sync:enter",
  syncStartOver: "sync:startOver",
  syncCancel: "sync:cancel",
  syncCode: "sync:code",
  syncChangeCode: "sync:changeCode",
  syncComputers: "sync:computers",
  syncRemove: "sync:remove",
  syncTurnOff: "sync:turnOff",
  syncDeleteAll: "sync:deleteAll",
  saveSyncCode: "sync:saveCode",
} as const satisfies Record<IpcMethod, string>;

/** Events main pushes to a window (webContents.send) → their payload. */
export interface IpcEvents {
  state: AppState;
  levels: { me: number; them: number };
  meetings: undefined;
  nav: Nav;
  live: Seg[];
  partial: LivePartial;
  toast: string;
  prompt: PromptView;
  models: ModelsView;
}

export type IpcEvent = keyof IpcEvents;

export const IPC_EVENTS = [
  "state",
  "levels",
  "meetings",
  "nav",
  "live",
  "partial",
  "toast",
  "prompt",
  "models",
] as const satisfies readonly IpcEvent[];
// Compile-time: no event of IpcEvents is missing from IPC_EVENTS.
const _allEvents: Exclude<IpcEvent, (typeof IPC_EVENTS)[number]> extends never ? true : false = true;
void _allEvents;

/** Capture window → main, fire-and-forget (recorder protocol: one message + its PCM). */
export const REC_CHANNEL = "rec:msg";

/** Preload → main, synchronous at window start: the channel table and the events (see header). */
export const CONTRACT_CHANNEL = "ipc:contract";
export interface ContractTable {
  methods: Record<IpcMethod, string>;
  events: readonly IpcEvent[];
  rec: string;
}

/** The table the preload builds `window.bridge` from (it cannot import this file). */
export function contractTable(): ContractTable {
  return { methods: { ...IPC_CHANNELS }, events: IPC_EVENTS, rec: REC_CHANNEL };
}

/** `window.bridge` as the renderers see it. */
export type Bridge = { [K in IpcMethod]: (...args: IpcMethods[K]["args"]) => Promise<IpcMethods[K]["ret"]> } & {
  send(msg: Msg, pcm?: Float32Array): void;
  on<E extends IpcEvent>(event: E, cb: (payload: IpcEvents[E]) => void): void;
};
