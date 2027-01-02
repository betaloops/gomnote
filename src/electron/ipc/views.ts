/**
 * What main sends the renderers (app, capture, prompt windows): the view types of the IPC contract
 * (contract.ts). Main's handlers are type-checked against these, so main and the UI cannot drift.
 *
 * Types only, no imports: the renderer scripts' program includes this file (renderers are plain
 * scripts and see these through globals.d.ts), and it must not pull Node code into it.
 */

export type Track = "me" | "them";
export type SegTrack = "me" | "them" | "mixed";
/** From the capture (core/recorder.ts WarnCode); kept in session.json. */
export type CaptureWarn = "no-system-audio" | "device-changed" | "no-mic";
/** Shown while recording. `low-disk` is of the moment, never saved. */
export type Warn = CaptureWarn | "low-disk";
export type Msg =
  | { t: "pcm"; track: Track; ms: number; n: number }
  | { t: "level"; me: number; them: number }
  | { t: "warn"; code: CaptureWarn };

export type MeetingStatus = "recording" | "stopped" | "processing" | "done" | "failed";

export interface MeetingItem {
  id: string;
  title: string;
  /** Nobody named it yet, neither the user nor a summary: `title` is only its date and time. */
  untitled: boolean;
  createdAt: string;
  durationSec: number;
  status: MeetingStatus;
  /** Folder id; null = "Chưa phân loại". An id no folder has any more counts as null. */
  folder: string | null;
  /** Summary template chosen for this meeting; null = the folder's (Folder.template), else "general". */
  template: string | null;
  /** Template suggested for this meeting (app/meetings.ts); shown while `template` is unset. */
  templateSuggest: { id: string; from: "recurring" | "context" } | null;
  hasNote: boolean;
  error?: string;
  todos: { done: number; total: number } | null;
  /** Name of the computer that has the recording; null = this one (or none has it). */
  recordedOn: string | null;
  /** "Keep only on this computer". */
  localOnly: boolean;
  /** What sync has to say about this meeting; null = nothing. */
  sync: SyncMark | null;
}

/**
 * `keeping`: to be kept only here, the server still has it. `excluded`: another account's. `kept`: kept only on another
 * computer, with edits here that were not sent. `unsent`: the last sync failed and it has edits. The rest: why it is not synced.
 */
export type SyncMark = "local-only" | "keeping" | "excluded" | "kept" | "unsent" | "too-large" | "newer" | "unreadable" | "broken";

export type Seg = {
  id: string;
  track: SegTrack;
  start: number;
  end: number;
  text: string;
  speaker?: string;
  /** Real-time tentative text, rewritten until final. */
  partial?: boolean;
  /** Live only: tentative name from a saved voice (src/adapters/speaker/live.ts). */
  hint?: { name: string; source: "voice"; similarity: number };
  /** Words the ASR engine was unsure of, in text order (src/domain/asr/confidence.ts). */
  doubt?: { w: string; p: number }[];
  /** Start time of each whitespace token of `text` (src/domain/output/word-times.ts); absent in older notes. */
  wt?: number[];
};

/** Parts of a meeting in a PDF (src/domain/output/pdf.ts). */
export interface PdfParts {
  summary: boolean;
  transcript: boolean;
  notes: boolean;
}

export interface SpeakerView {
  id: string;
  display: string;
  named: boolean;
  auto: boolean;
  similarity: number | null;
  sec: number;
  hasClip: boolean;
}

export interface VoiceItem {
  id: string;
  name: string;
  /** Job title; "" = none. */
  title: string;
  sec: number;
  updatedAt: string;
}

/** Danh bạ (app/meeting-service.ts listContacts): a saved voice. */
export type ContactItem = VoiceItem;

/** Mục "Thuật ngữ" (src/app/terms.ts): the term library (one list, A→Z), the review queue, the ignore list. */
export interface TermsView {
  /** Every library term, A→Z. */
  terms: string[];
  /** Suggested terms waiting for the user (same shape as app/term-queue.ts QueuedTerm). */
  queue: {
    key: string;
    term: string;
    /** Library term it looks like a mishearing of: the app asks "Có phải …?". */
    like: string | null;
    meetings: { id: string; title: string; at: number; quote: string }[];
  }[];
  /** "Không gợi ý nữa": never suggested again. */
  ignored: string[];
}

/** Same shape as src/domain/output/diff.ts (renderer scripts cannot import it). */
export interface TranscriptDiff {
  marks: Record<string, { from: number; to: number; other: string }[]>;
  changes: number;
  changedWords: number;
  words: number;
}

/** Same shape as src/domain/output/summary-edit.ts: `line` + `was` (the whole line as shown) say which line. */
export type SummaryEdit =
  | { op: "text"; line: number; was: string; text: string; sub?: boolean }
  | { op: "heading"; line: number; was: string; text: string }
  | { op: "delete"; line: number; was: string }
  | { op: "below"; line: number; was: string; text: string; sub?: boolean }
  | { op: "convert"; line: number; was: string }
  | { op: "move"; line: number; was: string; to: { line: number; was: string; side: "before" | "after" } }
  | { op: "todo"; text: string; sub?: boolean };

/** Same shape as src/domain/summarize/line.ts: what the LLM says about one line of the summary. */
export interface LineProposal {
  ask: "check" | "shorten";
  verdict: "same" | "change" | "not-said" | "not-task" | "unsure";
  text: string;
  diff: { k: "same" | "del" | "add"; s: string }[];
  reason: string;
  evidence: { t: number; who: string; text: string }[];
  partial: boolean;
  lost: string[];
}

export interface MeetingDetail extends MeetingItem {
  notePath: string | null;
  summary: string | null;
  segments: Seg[];
  speakers: SpeakerView[];
  noteWarnings: string[];
  /** The sound of the speakers was taken out of the mic before transcribing. */
  echoRemoved: boolean;
  captureWarnings: CaptureWarn[];
  asrModel: string | null;
  llmModel: string | null;
  summaries: {
    llmModel: string | null;
    createdAt: string;
    hasSummary: boolean;
    ownTranscript: boolean;
    /** Template id of that run; `templateName` only for a user's template (built-ins: TemplateItem.name). */
    template: string;
    templateName: string | null;
    /** The user changed its lines. */
    edited: boolean;
  }[];
  activeSummary: number;
  /** Ids of the templates that fit what was said, best first (src/domain/summarize/template-match.ts); [] = none stands out. */
  fitting: string[];
  /** The one "Create notes" takes as nobody chose one: what the meeting clearly is. Null = chosen, not sure, or notes made. */
  autoTemplate: string | null;
  /** Stopped, recorded here and without notes yet: recording can go on in it. */
  canContinue: boolean;
  /** Lines of the summary can be edited. */
  canEdit: boolean;
  /** "Keep only on this computer" can be chosen here. */
  canKeep: boolean;
  /** Recorded tracks the transcript player can play ([] = no audio on disk). */
  audio: SegTrack[];
  /** Several people talk into the mic: the "me" track is split by voice too. */
  sharedMic: boolean;
  /** "Ghi chú của tôi" (notes.md); "" = none. */
  myNotes: string;
  /** Steps of the last time the notes were made (session.json `run`); null = made before steps were kept. */
  run: ProcessingRun | null;
  /** What the meeting was about, guessed while recording (session.json `about…`, `heardTerms`); null = no guess. */
  context: MeetingContextView | null;
}

/** One step of making notes (src/app/stage.ts): shown as a checklist while it runs, kept afterwards. */
export interface ProcessingStep {
  /** Stable id of the step ("transcribe-me", "summary"…): a new event with the same key updates the step. */
  key: string;
  /** What the step does, in the UI language of the run ("Transcribe Me"). */
  title: string;
  /** Progress or result ("12/30 chunks"); absent = none. */
  detail?: string;
  state: "running" | "done" | "failed";
  /** Epoch ms. */
  startedAt: number;
  endedAt?: number;
}

/** Same shape as SessionMeta.run (src/core/data.ts). */
export interface ProcessingRun {
  mode: "normal" | "fresh" | "summary";
  startedAt: number;
  endedAt: number;
  ok: boolean;
  steps: ProcessingStep[];
}

export interface MeetingContextView {
  /** The context used (the guess, or the user's pick); null = none of the options ("Không đúng cái nào"). */
  about: string | null;
  /** `about` is the AI's best guess, not picked by the user. */
  auto: boolean;
  options: { about: string; score: number }[];
  /** Terms heard while recording, most telling first. */
  heard: string[];
}

/** Same shapes as src/core/i18n/translate.ts (renderer scripts cannot import it). */
export type LangPref = "vi" | "en" | "system";
export type I18nEntry = string | { one: string; other: string };
export interface I18n {
  /** Language in use. */
  lang: "vi" | "en";
  /** English text → translation (English: only plural forms). */
  dict: Record<string, I18nEntry>;
}

export type LiveStatus = {
  mode: "near-live" | "realtime" | "degraded" | "off";
  reason?: string;
  latencyMs?: number;
  recoversAt?: number;
  asr?: AsrView;
};

/**
 * One live term suggestion (domain/lang/live-terms.ts LiveTermHint): known = in the library, not in this meeting;
 * similar = a word heard close to library term `term` (`heard`); new = in no library.
 */
export interface LiveTermView {
  key: string;
  kind: "known" | "similar" | "new";
  term: string;
  heard?: string;
  count: number;
  quote: string;
  inNotes: boolean;
}

/**
 * The context guess: waiting for enough transcript (`tries`: guesses made so far, the user has not picked), asking the
 * model, done (picked by the user, or no guess left), or off (no API LLM / turned off / no prompt sent / never clear).
 */
export type LiveContextState = {
  state: "waiting" | "guessing" | "done" | "off";
  reason?: "no-api" | "disabled" | "no-prompt" | "gave-up";
  tries?: number;
};

/** Steps of making notes, by the model they run on: DTLN-aec, whisper/cloud ASR, CAM++, glossary (no model), LLM. */
export type ProcessingPhase = "echo" | "asr" | "speakers" | "lexicon" | "llm" | "note";

/** The optional account on the project's server (src/app/account.ts). */
export type AccountView =
  | { state: "signed-out"; error: string | null }
  | { state: "signing-in"; error: null }
  | {
      state: "signed-in";
      email: string;
      /** Profile edits the server could not be given yet. */
      unsynced: boolean;
      error: string | null;
      /** When Pro ends, ISO time; null = no Pro, or no end. */
      proUntil: string | null;
      /** Just signed in, and the user has not been told yet. `trialDays`: Pro to try started with it; null = it did not. */
      greet: { trialDays: number | null } | null;
    };

/** Pro features (core/cloud.ts FEATURES) and what the account may do with each (domain/account/features.ts). */
export type FeatureId = "sync" | "llm";
export type FeatureState = "locked" | "expired" | "available";

/**
 * Why sync ended on this computer: turned off here, removed from the list on another computer, everything synced deleted, or
 * started over with a new code.
 */
export type SyncEnded = "off" | "removed" | "deleted" | "restarted";

/** Why sync stopped here without being turned off on this computer: Home says so, until the user puts it aside. */
export type SyncStopped = Exclude<SyncEnded, "off"> | "expired" | "signed-out";

/** What the user can leave out of sync on a computer (config `sync`). Meetings always sync; recordings never do. */
export type SyncKind = "mine" | "terms" | "templates" | "contacts" | "keys";

/** Sync between computers, on this one (app/sync.ts). `ask`: offer it once, the account can use it. */
export interface SyncView {
  state: "off" | "on";
  /** null = on, or never was. */
  ended: SyncEnded | null;
  /** null = nothing to say, or it was put aside. */
  stopped: SyncStopped | null;
  /** The server has synced data of this account. False also when it is not known. */
  data: boolean;
  /** Computers that sync. null = not known. */
  computers: number | null;
  ask: boolean;
  /** What this computer syncs; chosen before it is turned on too. */
  kinds: Record<SyncKind, boolean>;
  /** null = not on here. */
  status: SyncStatus | null;
}

/** Sending and receiving (app/sync-engine.ts). */
export interface SyncStatus {
  /** Meetings of the pass under way; null = nothing to do now. */
  progress: { done: number; total: number } | null;
  /** ISO time of the last complete pass since the app started. */
  syncedAt: string | null;
  /** Why something is not synced, in the UI language. */
  problem: string | null;
  /** Meetings of another account on this computer, left out until the user says otherwise. */
  excluded: number;
  /** The same for the folders, terms, templates and contacts here. */
  libraryExcluded: boolean;
  /** Meetings that can be restored. */
  deleted: number;
}

export interface DeletedMeeting {
  uid: string;
  title: string;
  createdAt: string;
  deletedAt: string;
}

export interface SyncComputer {
  id: string;
  /** null = it cannot be read. */
  name: string | null;
  /** ISO time, to the hour. */
  lastSeen: string;
  current: boolean;
}

/** What the sync dialog shows next. `failed`: stays where it is, with the reason. `replaces`: sync is on, this is to be the new code. */
export type SyncStep =
  | { step: "new-code"; code: string; cloudFolder: string | null; replaces: boolean }
  | { step: "show"; code: string; error?: string }
  | { step: "enter-code"; error?: string }
  | { step: "done" }
  | { step: "failed"; error: string };

export type FeedbackKind = "bug" | "idea" | "other";

export interface AppState {
  appName: string;
  /** This build, x.y.z. */
  appVersion: string;
  /** System, its version and the processor: "macOS 26.6 (arm64)". */
  system: string;
  recording: {
    id: string;
    /** Clock time at which the meeting's 0:00 lies: breaks taken before (stop, continue) are left out. */
    startedAt: number;
    warnings: Warn[];
    live: LiveStatus;
    /** Terms suggested for this meeting from the live transcript and the notes (app/live-terms.ts). */
    termHints?: LiveTermView[];
    /** Terms added to the meeting without asking (heard for sure); each can be taken out ("Không phải"). */
    termsAdded?: LiveTermView[];
    /** The meeting's context sentence now: the best guess (`aboutAuto`), the user's pick, or "" (none). */
    about?: string;
    aboutAuto?: boolean;
    /** The guessed contexts offered, best first (score: the model's own 0–1). */
    aboutOptions?: { about: string; score: number }[];
    /** Guessing the context from the transcript so far (app/live-context.ts). */
    context?: LiveContextState;
    /** The sentence the next live chunk sends to whisper (tầng 1); unset = none is sent (engine, or no prompt). */
    prompt?: string;
  } | null;
  /** The meeting stopped last in this run, still waiting for "Continue recording" or "Create notes" (tray menu). */
  stopped: string | null;
  busy: "starting" | "stopping" | null;
  /** `phase`: which model the current step runs on (app/stage.ts); null before the first step. */
  processing: { id: string; stage: string; phase: ProcessingPhase | null; steps: ProcessingStep[] } | null;
  queue: string[];
  llm: { kind: "anthropic" | "openai" | "local" | "claude-code" | "cloud" | "custom" | "none"; label: string };
  /** ASR engine the next note uses. */
  asr: AsrView;
  /** Names of the versions of the project's own models, by id (AiSettingsService.ownModels). */
  ownModels: Record<"text" | "speech", Record<string, string>>;
  /** Goes up when AiSettings changed without the window asking for it (the account, the server's models). */
  settingsRev: number;
  lastError: string | null;
  /** Cài đặt → Hồ sơ; "" = not set (the app says "Tôi"). */
  profileName: string;
  /** Cài đặt → Hồ sơ: about the user and their work, context for every LLM prompt; "" = not set. */
  profileAbout: string;
  /** Cài đặt → Ngôn ngữ giao diện: the choice; the language in use is window.i18n.lang. */
  language: LangPref;
  folders: Folder[];
  /** Summary templates, "general" first (src/app/templates.ts). */
  templates: TemplateItem[];
  /** Meeting detection: call apps on the mic now; error = helper not running. */
  meetingDetect: MeetingDetectState;
  /** The onboarding is shown (first launch, or reopened from the menu). */
  onboarding: boolean;
  /** Models being downloaded (or a needed one that failed): sidebar, onboarding, Dock, tray. null = nothing to show. */
  download: DownloadSummary | null;
  /** Bytes of the models whose download the user put off (home page: a bar with Download); 0 = none. */
  modelsLater: number;
  /** Why the meetings in `queue` are not processed yet (e.g. waiting for a model download); null = not held. */
  queueWait: string | null;
  /** Suggested terms waiting in the review queue (mục "Thuật ngữ"). */
  termsPending: number;
  /**
   * A newer version (app/update.ts): home banner + tray line; null = none or put aside.
   * `ready`: downloaded, installed on quit or by "Restart now". Otherwise the user downloads it from the website.
   * `restartAt`: it restarts by itself then (epoch ms), unless the user stops it; null = no countdown.
   */
  update: { version: string; notes: string; ready: boolean; restartAt: number | null } | null;
  /** Cài đặt → Tuỳ chọn → Chung. */
  general: GeneralSettings;
  /** null = no server (core/app.ts CLOUD_URL, overridden with an empty one). */
  account: AccountView | null;
  /** null = this build has no server: nothing about Pro is shown. */
  features: Record<FeatureId, FeatureState> | null;
  sync: SyncView | null;
}

/** Overall progress of the models in the download line (src/app/models.ts summary()). */
export interface DownloadSummary {
  /** downloading; paused (while recording); retrying (network lost, retryAt); failed (needs the user: error). */
  state: "downloading" | "paused" | "retrying" | "failed";
  /** Bytes on disk (stopped parts included) of the models in line, out of `total`. */
  done: number;
  total: number;
  /** 0–100, whole. */
  pct: number;
  /** Display name of the model downloading now (or next, or the one that failed). */
  current: string;
  /** Models in line, `current` included. */
  left: number;
  /** Estimated seconds left at the recent speed; null = not known yet. */
  etaSec: number | null;
  retryAt: number | null;
  error: string | null;
}

/** Same shapes as src/app/onboarding.ts. */
export type MicAccess = "not-determined" | "granted" | "denied" | "restricted" | "unknown";
export type SystemAudioAccess = "granted" | "denied" | "unknown";
/** A running browser and whether its tabs may be read (Automation). */
export interface BrowserAccess {
  browser: string;
  ok: boolean;
  denied: boolean;
}
export interface OnboardingInfo {
  mic: MicAccess;
  /** Last probe of "System Audio Recording" this run; "unknown" = not probed yet. */
  audio: SystemAudioAccess;
  /** macOS has asked before (probed once, or meetings exist): probing again shows no question. */
  audioAsked: boolean;
  models: ModelsSetup;
}
/** Who writes the summaries when it is not the local LLM. */
export type SetupService = "cloud" | "claude-code" | "anthropic" | "openai";
/** The text model of the onboarding: "all" = the local LLM too, "speech" = none yet, or a service. */
export type SetupPlan = "all" | "speech" | SetupService;
/** The speech model of the onboarding: on this computer, or a service. */
export type SetupSpeech = "whisper-local" | "hosted" | "soniox";
export interface SetupChoice {
  speech: SetupSpeech;
  text: SetupPlan;
}
/** The "models" step of the onboarding (app/onboarding.ts modelsSetup). */
export interface ModelsSetup {
  /** ask = models to download; downloading = they are on their way; ready = nothing to ask. */
  state: "ask" | "downloading" | "ready";
  /** Proposed on this computer: "speech" = too little memory for the local LLM. */
  plan: "all" | "speech";
  /** The local LLM and the free memory it needs. */
  textModel: { name: string; ramBytes: number };
  /** Bytes to download: what every recording needs, Whisper, the local LLM. 0 = here already. */
  bytes: { base: number; speech: number; text: number };
  /** Bytes there is disk space for; null = unknown. */
  room: number | null;
  /** The speech model chosen already. */
  speech: SetupSpeech;
  /** Soniox has its key. */
  sonioxKey: boolean;
  /** The server has no speech model of the project's own (yet). */
  noOwnSpeech: boolean;
  /** The service chosen already; null = the local LLM. */
  service: SetupService | null;
  claudeFound: boolean;
}

/** Same shapes as src/domain/meeting-detect/prompt.ts. */
export type PromptAction = "record" | "dismiss" | "stop" | "continue";
export interface PromptView {
  kind: "start" | "stop";
  appName: string;
  badge: string;
  timeoutMs: number;
  title: string;
  primary: { label: string; action: PromptAction };
  secondary: { label: string; action: PromptAction };
}

/** One switch of Cài đặt → Tuỳ chọn → Chung (src/app/general.ts). */
export type GeneralSwitch = "login" | "updateInstall" | "updateRestart" | "dock" | "menuBar";

export interface GeneralSettings {
  /** Opens at login, as the system has it. `blocked`: asked for, but switched off in System Settings (macOS). null = not from source. */
  login: "on" | "off" | "blocked" | null;
  /** null = no such thing on this system (Windows). `able`: this copy can replace itself. */
  update: { able: boolean; install: boolean; restart: boolean } | null;
  /** Where the app shows on macOS, at least one of the two; null elsewhere. */
  icons: { dock: boolean; menuBar: boolean } | null;
}

export interface MeetingDetectState {
  enabled: boolean;
  error: string | null;
  /** Reading a browser's tabs failed (usually the Automation permission). */
  webError: string | null;
  holding: { app: string; since: number; confirmed: boolean }[];
  /** Meetings in a browser are detected too (browsers configured). */
  web: boolean;
  /** Reading tabs needs a system permission per browser (macOS Automation); none on Windows. */
  webPermission: boolean;
}

/** Same shape as src/domain/folders/folders.ts. */
export interface Folder {
  id: string;
  name: string;
  /** Default summary template of its meetings; unset = general. */
  template?: string;
}

/** Same shape as src/app/templates.ts TemplateItem: a summary template, named in the UI language. */
export interface TemplateItem {
  /** A built-in the user edited; `editable`: a built-in that may be edited (all but "general"). */
  edited?: boolean;
  editable?: boolean;
  id: string;
  name: string;
  hint: string;
  builtIn: boolean;
  sections: { heading: string; each: boolean }[];
}

/** Same shape as src/app/templates.ts TemplateDraft: a template in the editor (Cài đặt → Mẫu tóm tắt). id null = new. */
export interface TemplateDraft {
  id: string | null;
  name: string;
  hint: string;
  sections: { heading: string; guide: string; each: boolean }[];
  rules: string;
  other: boolean;
}

export type Result = { ok: boolean; error?: string };

export type Nav =
  | { view: "new" }
  | { view: "stop" }
  | { view: "onboarding"; step?: number }
  | { view: "settings"; pane?: string }
  | { view: "home"; folder?: string }
  | { view: "terms" }
  | { view: "contacts" }
  | { view: "meeting"; id: string; tab?: string };

export type Provider = "auto" | ApiProviderId | "local" | "claude-code" | "cloud" | "custom";
export type ApiProviderId = "anthropic" | "openai";
/** Cloud services that take an API key. */
export type KeyOwner = ApiProviderId | "soniox";
export interface ApiSettings {
  name: string;
  /** Environment variable the key may come from instead. */
  env: string;
  console: string;
  /** Where the key comes from: saved in the app (Keychain), the shell environment, or none. */
  key: { source: "app" | "env" | null; hint: string | null };
  model: string;
  /** The model in use + the built-in suggestions (adapters/llm/apis.ts). Checking a key adds none. */
  models: string[];
  /** Cost estimate by model id, USD per hour of meeting; models with no known price are missing (app/model-prices.ts). */
  costPerHour: Record<string, number>;
}
export interface AiSettings {
  provider: Provider;
  /** The day the prices behind the cost estimates were read (YYYY-MM-DD). */
  pricesAsOf: string;
  /** In "auto" order: anthropic, openai. */
  apis: Record<ApiProviderId, ApiSettings>;
  local: { model: string; missing: string | null };
  /** The user's own Claude Code (`claude -p`, their Claude plan): `command` null = not found on this machine. */
  claudeCode: { model: string; models: string[]; command: string | null };
  /**
   * "Custom", a service by its address, one per task: `baseUrl` "" = not set up yet, `host` = its name, `models` = the names used so
   * far, `key` = the end of its key, `shared` = the other task uses the same address.
   */
  custom: Record<
    "text" | "speech",
    { baseUrl: string; host: string; model: string; models: string[]; key: string | null; onThisComputer: boolean; shared: boolean }
  >;
  /** What the text models are good for, by id (app/model-picks.ts). */
  textModels: Record<string, ModelNote>;
  /** The chosen service is not connected yet: the model on this computer does its work (AiSettingsService.standIn). */
  standIn: { asr: boolean; llm: boolean };
  /**
   * The project's own models, for accounts with Pro. `noSpeech`: the server has no speech recognition (yet). Null in a build
   * without a server.
   */
  cloud: { text: OwnModels; speech: OwnModels; noSpeech: boolean } | null;
  /** What the next note will use. */
  effective: AppState["llm"];
  /** Language summaries are written in. */
  summaryLanguage: SummaryLanguage;
  summaryLanguages: SummaryLanguage[];
  asr: {
    engine: AsrEngineId;
    /** Language of new meetings; what speech recognition is forced to. */
    language: MeetingLanguage;
    languages: MeetingLanguage[];
    /** What the speech models are good for in that language, by id (app/model-picks.ts). */
    models: Record<string, ModelNote>;
    /** Soniox takes the meeting's terms (config asr.soniox.useGlossary) / streams text while recording. */
    sonioxTerms: boolean;
    sonioxRealtime: boolean;
    whisperModel: string;
    sonioxModel: string;
    /** Cost estimate, USD per hour of meeting. */
    sonioxCost: { from: number; to: number };
    sonioxKey: { source: "app" | "env" | null; hint: string | null };
  };
}
/** `model`: the chosen version. `models`: what the server offers, the chosen one included. `gone`: it is not offered any more. */
export interface OwnModels {
  model: string;
  models: { id: string; name: string }[];
  gone: boolean;
}
/** Same as src/core/asr.ts MEETING_LANGUAGES. "vi" = Vietnamese with English terms mixed in. */
export type MeetingLanguage = "vi" | "en";
/** Same as src/core/llm.ts SUMMARY_LANGUAGES. "auto" = the language most of the transcript is in. */
export type SummaryLanguage = "auto" | MeetingLanguage;
/** One column of the speech model comparison: a Whisper registry id, or Soniox. */
export interface ModelNote {
  /** Display name, for a model the registry does not have. */
  name?: string;
  recommended: boolean;
  /** A few words on what it is good for, in the UI language. */
  blurb: string;
}
/** Cài đặt → Model AI (src/app/models.ts). */
export type ModelKind = "whisper" | "llm" | "vad" | "speaker" | "echo";
export interface ModelItem {
  id: string;
  /** Display name (registry). */
  name: string;
  kind: ModelKind;
  bytes: number;
  /** Estimated RAM while it runs (0 = negligible). */
  ramBytes: number;
  recommended: boolean;
  legacy: boolean;
  required: boolean;
  state: "installed" | "missing" | "downloading" | "queued";
  /** Bytes of a stopped download kept on disk (resumed by the next download). */
  partial: number;
  progress: { done: number; total: number } | null;
  /** The model the next recording / note uses (whisper, local LLM). */
  selected: boolean;
  /** Loaded by a running job right now. */
  inUse: boolean;
  /** Last download failed. */
  error: string | null;
  /** Network lost: the download is tried again at this time (epoch ms). */
  retryAt: number | null;
}
export interface ModelsView {
  items: ModelItem[];
  dir: string;
  /** Bytes of the listed models on disk (parts included). */
  usedBytes: number;
  freeBytes: number | null;
  /** Configured refs (registry id or a custom path) and their display names. */
  whisper: { ref: string; name: string };
  llm: { ref: string; name: string };
  /** Chosen, downloading, and in use as soon as they are here. */
  wanted: { whisper: string | null; llm: string | null };
  /** Downloads wait while a meeting is recorded (bandwidth goes to the call). */
  paused: "recording" | null;
}

export type AsrEngineId = "whisper-local" | "openai-compatible" | "soniox" | "hosted";

/** Tentative real-time text of one track ("" = none). */
export interface LivePartial {
  track: string;
  start: number;
  text: string;
}

/** Where speech is recognized: on this computer, or a cloud service (name = "Soniox", "Whisper large-v3"…). */
export type AsrView = { cloud: boolean; name: string };
