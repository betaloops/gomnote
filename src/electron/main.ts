/**
 * Electron shell: the composition root. It reads the environment, builds the controllers of src/app/ (use
 * cases, no Electron) and wires them to Electron (windows, tray, menus, dialogs, permissions, IPC, lifecycle).
 *
 *   app window (UI: sidebar of meetings + detail)          ← can close/reload freely
 *   capture window (hidden; getUserMedia mic + getDisplayMedia loopback)
 *     ──RecorderMessage over IPC──▶ RecordingSession (RecorderSink)            app/recording.ts
 *     ──▶ me.opus / them.opus, 1 page per second
 *     near-live worker next to it (CLI child)                                  app/live.ts
 *   stop ──▶ step-1 CLI as a child process (`run --session <dir>`) ──▶ .md     app/queue.ts, app/cli-runner.ts
 *   meetings: rename, name a speaker, folders, "Tóm tắt lại"…                  app/meeting-service.ts
 *   tray: status only (recording timer), quick start/stop                     main/menus.ts
 *   meeting detection popup                                                    app/meeting-detect.ts
 *   AI settings, keys (Keychain)                                               app/ai-settings.ts
 *   models: download, delete, choose (Cài đặt → Model AI)                       app/models.ts
 *   every IPC call (dialogs, then app/)                                        main/ipc-handlers.ts
 *
 * State the window shows lives in one Store (app/store.ts): controllers change it and call `changed()`;
 * the window and the tray title follow.
 *
 * Processing runs in a child process, one session at a time: whisper and the LLM never share RAM with
 * each other, and a pipeline crash cannot take the recorder down.
 *
 * The app never plays a sound (loopback would record it): notifications are silent, status is visual.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  app,
  type BrowserWindow,
  dialog,
  Menu,
  nativeImage,
  Notification,
  protocol,
  safeStorage,
  shell,
  systemPreferences,
  Tray,
  utilityProcess,
} from "electron";
import { APP, appSupportDir, CLOUD_URL, env, UPDATE_URL } from "../core/app.js";
import { cloudOrigin, HttpCloudClient } from "../adapters/cloud/client.js";
import { listenForLlm } from "../adapters/cloud/llm-relay.js";
import { listenForCallback } from "../adapters/cloud/loopback.js";
import { fetchLatest } from "../adapters/update/latest.js";
import { platformKey } from "../domain/update/release.js";
import { loadConfig } from "../core/config.js";
import { isLangPref, lang, resolveLang, setLang, t } from "../core/i18n/index.js";
import { MicWatch } from "../adapters/meeting-detect/watch.js";
import { appRunning, readTabs } from "../adapters/meeting-detect/browser.js";
import { readTabsWindows } from "../adapters/meeting-detect/browser-windows.js";
import { DesktopCaptureSource } from "../adapters/recorder/desktop-capturer/desktop-capturer.js";
import { MockFileSource, parseMockSpec } from "../adapters/recorder/mock/mock-source.js";
import type { RecorderSource } from "../core/recorder.js";
import { readUserNotes, updateSession } from "../adapters/storage/sessions.js";
import { getMeeting, isMeetingId, isPlayTrack, listMeetings, meetingDir, playbackFile, saveMeetingRun } from "../app/meetings.js";
import { AUDIO_SCHEME, fileResponse } from "./media.js";
import { initialOnboarding, parseOnboardingView, showOnboarding } from "../app/onboarding.js";
import { AiSettingsService, KEY_IDS } from "../app/ai-settings.js";
import { CloudLlm } from "../app/cloud-llm.js";
import { ModelManager, neededModels } from "../app/models.js";
import { reapModelServer } from "../adapters/models/ram.js";
import { findModel } from "../adapters/models/registry.js";
import { CliRunner } from "../app/cli-runner.js";
import { MeetingService } from "../app/meeting-service.js";
import { NoteRepo } from "../adapters/storage/notes.js";
import { FolderRepo } from "../adapters/storage/folders.js";
import { GlossaryRepo, LexiconRepo } from "../adapters/storage/glossary.js";
import { TemplateRepo } from "../adapters/storage/templates.js";
import { VoiceRepo } from "../adapters/storage/voices.js";
import { closeCrashed, crashedSessions, migrateMeetings, prepareData, recoverInterrupted } from "../app/startup.js";
import { MeetingDetectController } from "../app/meeting-detect.js";
import { FolderService } from "../app/folders.js";
import { recurringSuggestion, TemplateService } from "../app/templates.js";
import { TermService } from "../app/terms.js";
import { LiveTermSuggester, livePrompt, livePromptSent } from "../app/live-terms.js";
import { LiveContextGuesser, liveLlm } from "../app/live-context.js";
import { appUserModelId } from "./main/installed.js";
import { loginItem, openedAtLogin, showInDock } from "./main/presence.js";
import { selfUpdate } from "./main/self-update.js";
import { installIpc } from "./main/ipc-handlers.js";
import { removeStaleShortcut } from "./main/stale-shortcut.js";
import { forMeetingLanguage } from "../domain/lang/meeting-language.js";
import { LineAssistant } from "../app/line-ask.js";
import { LiveWorker } from "../app/live.js";
import { liveTranscript } from "../app/live-transcript.js";
import { appMenuTemplate, trayMenuTemplate, trayTitle, type MenuActions } from "./main/menus.js";
import { trayIcons, type TrayIcons } from "./main/tray-icon.js";
import { GeneralService, iconsShown } from "../app/general.js";
import { PrefsFile } from "../app/prefs.js";
import { ProcessingQueue } from "../app/queue.js";
import { RecordingController } from "../app/recording.js";
import { Store } from "../app/store.js";
import { AccountService, MemorySlot } from "../app/account.js";
import { FeedbackService } from "../app/feedback.js";
import { SyncService } from "../app/sync.js";
import { SyncEngine } from "../app/sync-engine.js";
import { SyncedKeys } from "../app/sync-keys.js";
import type { SyncView } from "./ipc/views.js";
import { ProfileService } from "../app/profile.js";
import { KeyStore } from "../app/settings.js";
import { UpdateService } from "../app/update.js";
import { AppWindow, createCaptureWindow, PromptWindow, type Nav } from "./main/windows.js";
import { isInstalled } from "./main/installed.js";
import { refusedSwitches } from "./main/launch-switches.js";
import { ignoreBrokenStdio } from "./main/stdio.js";

ignoreBrokenStdio(); // before anything logs: a closed launch terminal must not crash the app

// Before `ready`: Chromium has not acted on them yet.
const refused = refusedSwitches(process.argv, { platform: process.platform, installed: isInstalled() });
if (refused.length) {
  console.error(`${APP.name} does not take command line switches: ${refused.join(" ")}`);
  process.exit(2);
}

const here = path.dirname(fileURLToPath(import.meta.url)); // dist/electron
const userConfig = path.join(appSupportDir(), "config.json");
// Before anything below writes it: no config.json yet = maybe a first launch (onboarding.ts).
const hadConfig = fs.existsSync(userConfig);
const cfg = loadConfig(fs.existsSync(userConfig) ? userConfig : undefined);
const selftestSec = Number(env("SELFTEST") ?? 0);
const screenshot = env("SCREENSHOT"); // dev: <png path>; view from <PREFIX>_SCREENSHOT_VIEW
// audio-mock (CLAUDE.md, additional architecture decision #1): play a file instead of the devices.
const audioMock = env("AUDIO_MOCK");
// Try the onboarding of another computer: <PREFIX>_RAM_GB, <PREFIX>_FREE_GB (free disk space). Only what it proposes changes.
const fakeRamGb = Number(env("RAM_GB") ?? 0);
const fakeDiskGb = Number(env("FREE_GB") ?? 0);
const isolated = selftestSec > 0 || !!screenshot || !!audioMock;
// Onboarding shown whatever app-state.json says: <PREFIX>_ONBOARDING=1, or a screenshot of it.
const onboardingForced = env("ONBOARDING") === "1" || (!!screenshot && parseOnboardingView(env("SCREENSHOT_VIEW") ?? "") !== null);

function log(m: string): void {
  console.log(`[${new Date().toISOString().slice(11, 19)}] ${m}`);
}

prepareData(cfg, { configFile: userConfig, writable: !isolated || !!env("HOME_DIR"), log });

const root = () => cfg.paths.recordingsDir;
let quitting = false;

// ───────────────────────── controllers ─────────────────────────

const prefs = new PrefsFile(path.join(appSupportDir(), "app-state.json"), isolated);

const store = new Store({
  appName: APP.name,
  appVersion: app.getVersion(),
  system: `${process.platform === "win32" ? "Windows" : "macOS"} ${process.getSystemVersion()} (${process.arch})`,
  recording: null,
  stopped: null,
  busy: null,
  processing: null,
  queue: [],
  llm: { kind: "none", label: "" }, // set below, once the settings service exists
  asr: { cloud: false, name: "" },
  ownModels: { text: {}, speech: {} },
  settingsRev: 0,
  lastError: null,
  profileName: cfg.profile.name,
  profileAbout: cfg.profile.about,
  language: isLangPref(cfg.ui.language) ? cfg.ui.language : "en",
  folders: [],
  templates: [], // in the UI language: applyLang
  meetingDetect: {
    enabled: cfg.meetingDetect.enabled,
    error: null,
    webError: null,
    holding: [],
    web: cfg.meetingDetect.browsers.length > 0,
    webPermission: process.platform === "darwin",
  },
  onboarding: false,
  download: null,
  modelsLater: 0,
  queueWait: null,
  termsPending: 0,
  update: null,
  general: { login: null, update: null, icons: null }, // read at launch: general.refresh
  account: null,
  features: null,
  sync: null,
});
const state = store.state;

const MAC = process.platform === "darwin";
const self = isolated
  ? null
  : selfUpdate({
      dir: homeFile("update"),
      current: app.getVersion(),
      leaving: () => {
        // Nobody was looking at the window: it stays closed after the restart too.
        if (!appWindow.get()?.isVisible()) prefs.write({ startHidden: Date.now() });
        leaving();
      },
      quit: () => app.quit(),
      log,
    });

/** Newer version (app/update.ts). <PREFIX>_UPDATE_URL: another latest.json (test). */
const update = new UpdateService({
  current: app.getVersion(),
  fetch: () =>
    fetchLatest(env("UPDATE_URL") ?? UPDATE_URL, { version: app.getVersion(), platform: platformKey(process.platform, process.arch) }),
  prefs,
  self,
  settings: () => cfg.update,
  recording: () => !!state.recording || !!state.busy,
  working: () => !!(state.recording || state.busy || state.processing || state.queue.length),
  inUse: () => state.onboarding || notesFocus !== null || state.meetingDetect.holding.some((h) => h.confirmed),
  onChange: (r, ready, restartAt) => {
    const starts = restartAt !== null && !state.update?.restartAt;
    state.update = r && { version: r.version, notes: r.notes, ready, restartAt };
    store.changed();
    if (starts && !appWindow.get()?.isFocused())
      notify(t("Restarting in 30 seconds to update"), t("Open {app} to cancel.", { app: APP.name }), () => showWindow());
  },
  log,
});
store.subscribe(() => update.appChanged());

/** Cài đặt → Tuỳ chọn → Chung. */
const general = new GeneralService({
  cfg,
  configFile: userConfig,
  store,
  login: isolated ? null : loginItem(),
  selfUpdate: MAC ? { able: !!self } : null,
  mac: MAC,
  showIcon: (icon, on) => {
    if (icon === "menuBar") showTray(on);
    else showInDock(on, () => showWindow());
  },
  updateChanged: () => {
    if (cfg.update.check && !isolated && !update.running) update.start();
    update.settingsChanged();
  },
});

/** The project's own models; set in createCloud. */
let cloudLlm: CloudLlm | null = null;
/** The API keys between the user's computers; set in createCloud. */
let syncedKeys: SyncedKeys | null = null;

const ai = new AiSettingsService({
  cfg,
  configFile: userConfig,
  secretsFile: path.join(appSupportDir(), "secrets.json"),
  cipher: safeStorage,
  ready: () => app.isReady(),
  env: process.env,
  lang,
  cloudLlm: () => cloudLlm,
  keyChanged: (id, removed) => {
    if (removed) syncedKeys?.removed(id);
    cloud?.engine.edited();
  },
  changed: ({ llm, asr, ownModels }) => {
    state.llm = llm;
    state.asr = asr;
    state.ownModels = ownModels;
    store.changed();
    autoDownload(); // e.g. switched to the local LLM, or to whisper on this computer
  },
});
state.llm = ai.llmInfo();
state.asr = ai.asrView();
state.ownModels = ai.ownModels();

/** Cài đặt → Hồ sơ; signed in, kept the same as the account's. */
const profile = new ProfileService({ cfg, configFile: userConfig, store });

/** The optional account; null while this build has no server. Dev runs keep their session in memory, never the user's. */
const cloudUrl = env("CLOUD_URL") ?? CLOUD_URL;
const computerName = os.hostname().replace(/\.local$/, "");
/** Meeting whose "My notes" has the cursor (the window says so). */
let notesFocus: string | null = null;
const cloud = cloudUrl ? createCloud(cloudOrigin(cloudUrl)) : null;
state.account = cloud?.account.view ?? null;
state.features = cloud?.account.features ?? null;
state.sync = cloud?.view() ?? null;

function createCloud(origin: string): {
  account: AccountService;
  feedback: FeedbackService;
  sync: SyncService;
  engine: SyncEngine;
  view: () => SyncView;
} {
  const client = new HttpCloudClient(origin, { version: app.getVersion() });
  const slot = (field: string) =>
    isolated && !env("HOME_DIR") ? new MemorySlot() : new KeyStore(path.join(appSupportDir(), "secrets.json"), safeStorage, field);
  const account: AccountService = new AccountService({
    client,
    origin,
    slot: slot("cloudSession"),
    profile,
    listen: listenForCallback,
    openBrowser: (url) => shell.openExternal(url),
    onChange: (v, finished) => {
      state.account = v;
      state.features = account.features;
      // Both tell the windows. Sync first: the dialog after a sign-in includes the offer to turn it on.
      sync.accountChanged();
      llm.accountChanged();
      if (finished) showWindow();
    },
    log,
  });
  const llm = new CloudLlm({
    account,
    client,
    listen: listenForLlm,
    onChange: () => {
      state.settingsRev++;
      ai.refresh(); // also tells the windows
    },
    log,
  });
  cloudLlm = llm;
  const sync: SyncService = new SyncService({
    account,
    client,
    origin,
    slot: slot("syncKeys"),
    computerName,
    folders: () => [cfg.paths.outputDir, cfg.paths.recordingsDir],
    asked: { read: () => prefs.read().syncAsked, write: (syncAsked) => prefs.write({ syncAsked }) },
    lapsed: { read: () => !!prefs.read().syncLapsed, write: (syncLapsed) => prefs.write({ syncLapsed }) },
    leaving: (wiped) => engine.leaving(wiped),
    onChange: () => {
      engine.start();
      showStatus.now();
    },
    log,
  });
  const apiKeys = new SyncedKeys({
    slot: slot("syncedKeys"),
    known: KEY_IDS,
    read: () => ai.storedKeys(),
    write: (keys) => {
      state.settingsRev++;
      ai.takeKeys(keys); // also tells the windows
    },
    active: () => cfg.sync.keys && !!sync.keys,
  });
  syncedKeys = apiKeys;
  const engine: SyncEngine = new SyncEngine({
    account,
    client,
    keys: () => sync.keys,
    recheck: () => sync.check(),
    get home() {
      return homeFile("sync");
    },
    root,
    notesDir: () => cfg.paths.outputDir,
    library: {
      get folders() {
        return new FolderRepo(foldersFile());
      },
      get templates() {
        return new TemplateRepo(templatesFile());
      },
      glossary: new GlossaryRepo(cfg.paths.glossaryFiles),
      lexicon: new LexiconRepo(cfg.paths.lexiconFiles),
      voices: new VoiceRepo(cfg.paths.voicesFile, cfg.speakers.model),
      starter: () => new GlossaryRepo([cfg.paths.glossaryStarter]).load().terms,
    },
    apiKeys,
    syncs: (kind) => cfg.sync[kind],
    computerName,
    appVersion: app.getVersion(),
    busy: (id) => state.recording?.id === id || state.processing?.id === id || state.queue.includes(id),
    editing: () => (appWindow.get() ? notesFocus : null),
    trash: (file) => shell.trashItem(file),
    changed: throttle(1000, () => showMeetings()),
    libraryChanged: () => {
      folders.load();
      templates.load();
      store.changed();
      showMeetings(); // also reloads the contacts and terms shown
    },
    onStatus: () => showStatus(),
    notice: (text) => send("toast", text),
    log,
  });
  const view = (): SyncView => ({ ...sync.view, kinds: { ...cfg.sync }, status: engine.status });
  const showStatus = throttle(300, () => {
    state.sync = view();
    store.changed();
  });
  const feedback = new FeedbackService({
    client,
    about: () => ({ app: `${APP.name} ${app.getVersion()}`, os: state.system, lang: lang() }),
    log,
  });
  return { account, feedback, sync, engine, view };
}

/**
 * Files in app support. Dev runs (screenshot, self-test, audio-mock) keep their own in the throw-away userData unless
 * <PREFIX>_HOME_DIR points somewhere: they never touch the user's.
 */
function homeFile(name: string): string {
  return path.join(isolated && !env("HOME_DIR") ? app.getPath("userData") : appSupportDir(), name);
}
function foldersFile(): string {
  return homeFile("folders.json");
}
function templatesFile(): string {
  return homeFile("templates.json");
}

/** At most once per `ms`, the last call included; `now` = without waiting. */
function throttle(ms: number, run: () => void): { (): void; now: () => void } {
  let timer: NodeJS.Timeout | null = null;
  let last = 0;
  const now = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    last = Date.now();
    run();
  };
  return Object.assign(
    () => {
      timer ??= setTimeout(now, Math.max(0, last + ms - Date.now()));
    },
    { now },
  );
}

const windowOptions = { dir: here, prefs, isolated, quitting: () => quitting, log };
const appWindow = new AppWindow(windowOptions);
const send = appWindow.send;
const showWindow = (nav?: Nav) => appWindow.show(nav);
// The page it shows meanwhile, with the same condition: renderer/app/account.ts.
store.subscribe((s) => appWindow.corner(s.account?.state === "signing-in" && !s.recording && !s.busy));
let termsRef: TermService | null = null;
let termsTimer: NodeJS.Timeout | null = null;
/** Meetings changed on disk: the window reloads them. */
const showMeetings = () => {
  send("meetings");
  // A run may have suggested terms: recount the review queue (it reads every session.json, so not on every event).
  if (termsTimer) clearTimeout(termsTimer);
  termsTimer = setTimeout(() => termsRef?.refresh(), 500);
};
/** The same, changed on this computer: sync sends it. */
const meetingsChanged = () => {
  showMeetings();
  cloud?.engine.edited();
};
const models = new ModelManager({
  cfg,
  configFile: userConfig,
  changed: (v) => {
    send("models", v);
    downloadChanged();
  },
  settingsChanged: () => ai.refresh(),
  needed: () => neededModels(cfg, { localLlm: ai.usesLocalLlm() }),
  later: { read: () => !!prefs.read().modelsLater, write: (on) => prefs.write({ modelsLater: on }) },
  ...(fakeDiskGb ? { freeBytes: () => fakeDiskGb * 1e9 } : {}),
  held: { read: () => prefs.read().modelsHeld ?? [], write: (ids) => prefs.write({ modelsHeld: ids }) },
  wanted: { read: () => prefs.read().modelsWanted ?? {}, write: (w) => prefs.write({ modelsWanted: w }) },
  use: (kind) => void (kind === "whisper" ? ai.setAsrEngine("whisper-local") : ai.setProvider("local")),
  cloud: (kind) => (kind === "whisper" ? cfg.asr.engine !== "whisper-local" && !ai.standIn().asr : !ai.usesLocalLlm() && !ai.standIn().llm),
  log,
});

/**
 * The models this setup needs download by themselves once the onboarding is over, unless put off there (app/models.ts ensure).
 * Off until launch is done (and always in dev runs: a screenshot must not start a 9 GB download).
 */
let autoDownloads = false;
function autoDownload(): void {
  if (!autoDownloads || state.onboarding) return;
  models.ensure();
  downloadChanged(); // the settings change how much was put off
}

/** What the sidebar, the onboarding, the Dock and the tray show. Pushed only when its coarse view changes. */
let downloadKey = "";
let hadDownload = false;
function downloadChanged(): void {
  const d = models.summary();
  state.download = d;
  state.modelsLater = models.laterBytes();
  const key =
    `${state.modelsLater}|` +
    (d ? `${d.state}|${d.pct}|${d.current}|${d.left}|${d.etaSec === null ? "" : Math.ceil(d.etaSec / 60)}|${d.error ?? ""}` : "");
  if (key === downloadKey) return;
  downloadKey = key;
  // Line done and every needed model here: say so once (silent, quy tắc #2).
  if (hadDownload && !d && !models.missingNeeded().length)
    notify(t("Models ready"), t("Recordings are transcribed and summarized on this computer."), () => showWindow());
  hadDownload = !!d && d.state !== "failed";
  store.changed();
}

/** Models of what runs now: those of the choice, or of the local model standing in for a service that is not connected. */
const modelsRunning = () => neededModels(ai.running(), { localLlm: ai.usesLocalLlm(ai.running()) });

/** The notes queue waits for a model of the next note still downloading (shown on the waiting meetings). */
function queueWait(): string | null {
  // Without the echo model a note is still made (pipeline/stages/echo.ts): offline, it does not wait for it.
  const ids = modelsRunning().filter((id) => findModel(id)?.kind !== "echo");
  const names = models.pendingNeeded(ids);
  if (names.length) return t("waiting for {models} to download", { models: names.join(", ") });
  if (models.laterBytes()) return t("waiting for the AI models, not downloaded yet");
  // A stand-in is never downloaded by itself: the user chose a cloud service, and may connect it any moment.
  const chosen = neededModels(cfg, { localLlm: ai.usesLocalLlm() });
  return models.missingNeeded(ids.filter((id) => !chosen.includes(id))).length
    ? t("waiting: connect the chosen service or download a model in Settings → AI models")
    : null;
}
const promptWindow = new PromptWindow(here);
let captureWin: BrowserWindow | null = null;

/** Folders, templates, terms or contacts changed by the user. */
const libraryEdited = () => cloud?.engine.edited();
const folders = new FolderService(foldersFile, store, libraryEdited);
/** The user's own summary templates. */
const templates = new TemplateService(templatesFile, store, folders, libraryEdited);

const terms = new TermService({
  root,
  files: () => cfg.paths.glossaryFiles,
  lexiconFiles: () => cfg.paths.lexiconFiles,
  store,
  meetingsChanged,
  edited: libraryEdited,
  log,
});
termsRef = terms;

const cli = new CliRunner({
  fork: (args, env) =>
    utilityProcess.fork(path.join(here, "..", "cli", "index.js"), args, {
      env,
      stdio: ["ignore", "pipe", "pipe"],
      serviceName: `${APP.name} CLI`,
    }),
  configFile: () => (fs.existsSync(userConfig) ? userConfig : undefined),
  templatesFile: () => (fs.existsSync(templatesFile()) ? templatesFile() : undefined),
  childEnv: () => ai.childEnv(),
  flags: (command) => ai.cliFlags(command),
  plainEnv: () => ({ ...process.env, [`${APP.envPrefix}_UI_LANG`]: lang() }),
  log,
});

const live = new LiveWorker({
  store,
  enabled: () => cfg.live.enabled,
  // The transcript during the meeting needs speech recognition on this computer (downloads wait while recording).
  missingModels: () => models.missingNeeded(neededModels(ai.running(), { localLlm: false })).length > 0,
  spawn: (dir, part, h) => cli.live(dir, part, h),
  sendSegments: (s) => {
    send("live", s);
    liveTerms.push(s);
    liveContext.push(s);
  },
  earlier: (dir) => liveTranscript(ai.running(), dir, log),
  sendPartial: (p) => send("partial", p),
  log,
});

const queue = new ProcessingQueue({
  store,
  run: (id, o) =>
    cli.pipeline(meetingDir(root(), id), new NoteRepo(cfg.paths.outputDir).pathFor(id), {
      mode: o.mode,
      template: meetings.runTemplate(id),
      onEvent: o.event,
    }),
  saveRun: (id, run) => saveMeetingRun(root(), id, run),
  // While recording, whisper belongs to the near-live worker (one model at a time, #6).
  mayRun: () => !(state.recording && cfg.live.enabled) && !lines.holdsModel,
  waitFor: queueWait,
  done: (id, ok) => {
    const title = getMeeting(root(), id)?.title ?? id;
    notify(ok ? t("Notes ready") : t("Could not create notes"), title, () => showWindow({ view: "meeting", id }));
  },
  meetingsChanged,
  stopping: () => quitting,
});

const detect = new MeetingDetectController({
  store,
  config: () => cfg.meetingDetect,
  micWatchBin: () => cfg.paths.micWatch,
  createWatch: (bin, opts, h, web) => new MicWatch(bin, opts, h, web),
  // Windows: the helper reads the tab in front of each window (UI Automation), no permission; appRunning only serves the
  // macOS permission question.
  readTabs: process.platform === "win32" ? (app, ms) => readTabsWindows(cfg.paths.micWatch, app, ms) : readTabs,
  appRunning: process.platform === "win32" ? async () => false : appRunning,
  webPermission: process.platform === "darwin",
  ui: promptWindow,
  quiet: isolated,
  record: () => {
    // The renderer starts it (startNew: in the folder open in the sidebar, no terms yet), window stays where it is.
    if (appWindow.get()) send("nav", { view: "new" });
    else showWindow({ view: "new" });
  },
  stopRecording: () => trayStop(),
  log,
});

const recording = new RecordingController({
  store,
  // Term suggestions follow the worker: empty at start; at stop (session.json free again) what is left goes to the queue.
  live: {
    load: (dir) => live.load(dir),
    start: (dir, part) => {
      liveTerms.reset();
      live.start(dir, part);
      liveContext.reset();
      liveTerms.update(); // the prompt shown on the recording screen
    },
    stop: async () => {
      const dir = recording.session?.dir;
      await live.stop();
      if (dir) liveTerms.finish(dir);
    },
  },
  root,
  language: () => cfg.asr.language,
  makeSource,
  suggestTemplate: (startMs) => recurringSuggestion(root(), startMs, templates.own),
  askMic: async () => {
    const micBefore = systemPreferences.getMediaAccessStatus("microphone");
    // askForMediaAccess is macOS only; on Windows the status follows Settings → Privacy → Microphone.
    if (process.platform === "darwin" && !audioMock && micBefore !== "granted") {
      const ok = await systemPreferences.askForMediaAccess("microphone");
      log(`microphone access: ${micBefore} → ${ok ? "granted" : "denied"}`);
    }
  },
  levels: (me, them) => send("levels", { me, them }),
  meetingsChanged,
  started: () => {
    void lines.release(); // before the near-live worker loads whisper
    detect.recordingStarted();
  },
  stopped: () => detect.recordingStopped(),
  cutShort: (id, message) => {
    send("toast", message);
    notify(t("Recording stopped"), message, () => showWindow({ view: "meeting", id }));
  },
  log,
});

/** Config of the meeting being recorded: its language is the one it started with, whatever is chosen since. */
const meetingCfg = () => forMeetingLanguage(ai.running(), recording.session?.language);

const liveTerms = new LiveTermSuggester({
  store,
  session: () => recording.session,
  glossaryFiles: () => cfg.paths.glossaryFiles,
  lexiconFiles: () => cfg.paths.lexiconFiles,
  enabled: () => meetingCfg().live.termHints,
  prompt: (terms, about, heard) => livePrompt(meetingCfg(), terms, about, heard),
  log,
  everyMs: 5000,
});

const liveContext = new LiveContextGuesser({
  store,
  session: () => recording.session,
  glossaryFiles: () => cfg.paths.glossaryFiles,
  lexiconFiles: () => cfg.paths.lexiconFiles,
  enabled: () => (!meetingCfg().live.autoContext ? "disabled" : livePromptSent(meetingCfg()) ? "on" : "no-prompt"),
  llm: () => liveLlm(ai.running(), ai.childEnv()),
  folder: () => {
    const id = recording.session?.folder;
    return store.state.folders.find((f) => f.id === id)?.name ?? "";
  },
  profile: () => cfg.profile.about,
  notes: () => (recording.session ? readUserNotes(recording.session.dir) : ""),
  dismissed: () => liveTerms.dismissedKeys(),
  applied: () => liveTerms.update(),
  templates: () => state.templates,
  suggested: () => meetingsChanged(),
  log,
});

const meetings = new MeetingService({
  root,
  store,
  recording,
  liveTranscript: (dir) => liveTranscript(ai.running(), dir, log),
  queue,
  folders,
  ai,
  cli,
  voices: () => new VoiceRepo(cfg.paths.voicesFile, cfg.speakers.model),
  templates: () => templates.own,
  changed: meetingsChanged,
  computerName,
  sync: cloud && {
    mark: (m) => cloud.engine.mark(m),
    hasDevice: (id) => cloud.sync.hasDevice(id),
    edited: (ms) => cloud.engine.edited(ms),
    isSynced: (uid) => cloud.engine.isSynced(uid),
    wasSynced: (uid) => cloud.engine.wasSynced(uid),
    deleting: (uid) => cloud.engine.deleting(uid),
    deletedHere: (uid, done) => cloud.engine.deletedHere(uid, done),
    syncAgain: (uid) => cloud.engine.syncAgain(uid),
  },
});

const lines = new LineAssistant({ root, store, config: () => ai.running(), env: () => ai.childEnv(), log });

// ───────────────────────── tray, menus ─────────────────────────

let tray: Tray | null = null;
let trayHasImage = false;
/** Windows (main/tray-icon.ts): the icon itself shows recording, since there is no tray title there. */
let winTray: TrayIcons | null = null;
let winTrayRecording = false;

/** Off only on macOS (Cài đặt → Tuỳ chọn → Chung); Windows lets the user hide it in the taskbar's own settings. */
function showTray(on: boolean): void {
  if (!on) {
    tray?.destroy();
    tray = null;
    return;
  }
  if (tray) return;
  const assets = path.join(here, "..", "..", "assets");
  winTray = process.platform === "win32" ? trayIcons(assets) : null;
  // Black + alpha "…Template.png" (+ @2x picked up by name): macOS tints it for light/dark menu bars.
  const trayImage = winTray?.idle ?? nativeImage.createFromPath(path.join(assets, "trayTemplate.png"));
  if (!winTray) trayImage.setTemplateImage(true);
  trayHasImage = !trayImage.isEmpty();
  tray = new Tray(trayImage);
  tray.setTitle(trayHasImage ? "" : " ◎");
  const popUp = () => tray?.popUpContextMenu(Menu.buildFromTemplate(trayMenuTemplate(state, menuActions)));
  // Windows: a click opens the app, as other tray icons do there; the menu is on the right button.
  tray.on("click", process.platform === "win32" ? () => showWindow() : popUp);
  tray.on("right-click", popUp);
}

/** Downloads wait while a meeting is recorded (the call keeps the bandwidth); also after a failed start. */
store.subscribe((s) => {
  if (s.recording) models.pause("recording");
  else models.resume();
});

/** Dock icon progress bar while models download. */
let dockKey = "";
store.subscribe((s) => {
  const w = appWindow.get();
  const d = s.download;
  const key = d ? `${d.pct}|${d.state}` : "";
  if (!w || key === dockKey) return;
  dockKey = key;
  if (!d) w.setProgressBar(-1);
  else
    w.setProgressBar(Math.max(d.pct, 1) / 100, { mode: d.state === "failed" ? "error" : d.state === "downloading" ? "normal" : "paused" });
});

store.subscribe((s) => {
  if (tray) {
    const { title, tooltip } = trayTitle(s, trayHasImage);
    if (winTray) {
      if (winTrayRecording !== !!s.recording) {
        winTrayRecording = !!s.recording;
        tray.setImage(winTrayRecording ? winTray.recording : winTray.idle);
      }
      tray.setToolTip(s.recording ? `${tooltip}${title}` : tooltip);
    } else {
      tray.setTitle(title);
      tray.setToolTip(tooltip);
    }
  }
  send("state", s);
});

/** Tray "Dừng" (and the detection popup's "Dừng ghi"). Shows the meeting: what comes next is asked there. */
function trayStop(): void {
  const id = state.recording?.id;
  if (!recording.session || !id) return;
  void recording.stop().then((dir) => {
    if (dir) showWindow({ view: "meeting", id });
  });
}

/** Tray "Ghi tiếp", for the meeting just stopped. */
async function trayContinue(): Promise<void> {
  const id = state.stopped;
  if (!id) return;
  const r = await meetings.continueRecording(id);
  if (!r.ok) send("toast", state.lastError ?? r.error ?? "");
  showWindow({ view: "meeting", id });
}

const menuActions: MenuActions = {
  show: () => showWindow(),
  newRecording: () => showWindow({ view: "new" }),
  stop: () => trayStop(),
  continueRecording: () => void trayContinue(),
  createNotes: () => {
    if (state.stopped) meetings.firstNotes(state.stopped);
  },
  quit: () => app.quit(),
  settings: () => showWindow({ view: "settings" }),
  models: () => showWindow({ view: "settings", pane: "models" }),
  welcome: () => openOnboarding(0),
  openNotes: () => void openDir(cfg.paths.outputDir),
  openRecordings: () => void openDir(root()),
  update: () => {
    const r = update.available;
    if (state.update?.ready) update.restart();
    else if (r) void shell.openExternal(r.url);
  },
};

async function openDir(dir: string): Promise<void> {
  fs.mkdirSync(dir, { recursive: true });
  await shell.openPath(dir);
}

/** UI language from the setting (src/core/i18n/): main's own text, and the dictionary the preload hands each window. */
function applyLang(): void {
  setLang(resolveLang(state.language, app.getPreferredSystemLanguages()));
  templates.refresh();
}

/** Cài đặt → Ngôn ngữ giao diện (already saved): rebuild menus, reload the app window (back on Cài đặt). */
function languageChanged(): void {
  const before = lang();
  applyLang();
  store.changed();
  if (lang() === before) return;
  Menu.setApplicationMenu(Menu.buildFromTemplate(appMenuTemplate(menuActions)));
  const w = appWindow.get();
  if (w) {
    // The onboarding's first step has the language too: stay there (the step is in sessionStorage).
    w.webContents.once("did-finish-load", () => send("nav", state.onboarding ? { view: "onboarding" } : { view: "settings" }));
    w.webContents.reload();
  }
}

// ───────────────────────── onboarding ─────────────────────────

/** Last "System Audio Recording" probe of this run (onboarding). */
let systemAudio: "granted" | "denied" | "unknown" = "unknown";

/**
 * Onboarding: is system audio allowed? There is no public API for that permission, so the capture
 * window opens loopback for a moment (DesktopCaptureSource.probeSystemAudio). The first probe makes macOS ask.
 * While recording, the recording itself answers (its no-system-audio warning).
 */
async function probeSystemAudio(): Promise<typeof systemAudio> {
  if (audioMock) return "granted";
  if (state.recording || state.busy) return state.recording?.warnings.includes("no-system-audio") ? "denied" : systemAudio;
  if (!captureWin || captureWin.isDestroyed()) return "unknown";
  prefs.write({ systemAudioAsked: true });
  systemAudio = (await desktop.probeSystemAudio()) ?? "unknown";
  log(`system audio access (onboarding): ${systemAudio}`);
  return systemAudio;
}

/** Show the onboarding at `step` (menu "Hướng dẫn bắt đầu…", screenshots). Saves nothing until finished. */
function openOnboarding(step: number): void {
  state.onboarding = true;
  store.changed();
  showWindow({ view: "onboarding", step });
}

// ───────────────────────── capture ─────────────────────────

const desktop = new DesktopCaptureSource(() => captureWin, { screenVideo: env("CAPTURE_VIDEO") === "screen" });

function makeSource(): RecorderSource {
  if (!audioMock) return desktop;
  const m = new MockFileSource(parseMockSpec(audioMock), { speed: 1 });
  void m.ended.then(() => log(`audio-mock: end of ${m.label} (${(m.sentMs / 1000).toFixed(0)}s)`));
  return m;
}

/**
 * Visual only. The app must never make a sound: loopback records everything
 * the Mac plays, and a note from a previous session can finish while the next
 * one is recording.
 */
function notify(title: string, body: string, onClick?: () => void): void {
  if (isolated || !Notification.isSupported()) return;
  const n = new Notification({ title: `${APP.name}: ${title}`, body, silent: true });
  if (onClick) n.on("click", onClick);
  n.show();
}

// ───────────────────────── crash recovery ─────────────────────────

/** Only crashed sessions need a decision now; unprocessed ones wait in the sidebar. */
async function recoverCrashed(): Promise<void> {
  for (const crashed of crashedSessions(root())) {
    const { response } = await dialog.showMessageBox({
      type: "question",
      message: t("The recording of “{title}” was interrupted.", { title: crashed.title }),
      detail: t(
        "What was recorded is kept (at most the last second is lost). You can continue recording into this meeting: the gap is filled with silence so the timing stays right.",
      ),
      buttons: [t("Create notes from what was recorded"), t("Continue recording"), t("Later")],
      defaultId: 0,
      cancelId: 2,
    });
    if (response === 1) {
      await recording.start({ resumeDir: crashed.dir });
      showWindow({ view: "meeting", id: crashed.id });
      return; // one recording at a time
    }
    closeCrashed(crashed, { process: response === 0, enqueue: (id) => queue.enqueue(id) });
  }
  meetingsChanged();
}

/**
 * Transcript player: `<scheme>://local/<meeting id>/<track>` → that track's audio, with Range
 * support (seeking). Refused while recording, like every sound of the app (quy tắc #2): loopback
 * would capture it. The renderer pauses the player when a recording starts.
 */
function installAudioProtocol(): void {
  protocol.handle(AUDIO_SCHEME, (req) => {
    try {
      if (state.recording) return new Response("recording", { status: 423 });
      const [, id, track] = new URL(req.url).pathname.split("/");
      if (!isMeetingId(id) || !isPlayTrack(track)) return new Response(null, { status: 404 });
      const f = playbackFile(root(), id, track);
      return f ? fileResponse(f, req.headers.get("range")) : new Response(null, { status: 404 });
    } catch (e) {
      log(`audio: ${(e as Error).message}`);
      return new Response(null, { status: 500 });
    }
  });
}

// ───────────────────────── dev: self-test and screenshots ─────────────────────────

function hardExit(): never {
  // With another instance of the same Electron.app running (the user's),
  // Electron's orderly shutdown was seen to hang on capture teardown
  // (process.exit takes the same path). Files are already closed here.
  process.kill(process.pid, "SIGKILL");
  throw new Error("unreachable");
}

/** <PREFIX>_SELFTEST=<sec>: record N seconds, stop without processing, print stats, quit. */
async function selftest(): Promise<void> {
  log(`selftest: recording ${selftestSec}s`);
  const r = await recording.start({ title: "selftest" });
  if (!r.ok) {
    log(`selftest FAILED: ${r.error}`);
    hardExit();
  }
  await new Promise((res) => setTimeout(res, selftestSec * 1000));
  const warnings = state.recording?.warnings ?? [];
  const dir = await recording.stop();
  if (dir) updateSession(dir, { status: "done" });
  log(`selftest done: ${dir}`);
  log(`selftest warnings: ${JSON.stringify(warnings)}`);
  hardExit();
}

/** <PREFIX>_SCREENSHOT=<png>: render the UI (view from <PREFIX>_SCREENSHOT_VIEW), save, quit. */
async function takeScreenshot(file: string): Promise<void> {
  const view = env("SCREENSHOT_VIEW") ?? "";
  // "prompt" / "prompt:stop": the meeting-detection popup alone.
  if (view === "prompt" || view === "prompt:stop") {
    detect.showPrompt({ kind: view === "prompt" ? "start" : "stop", app: "Microsoft Teams" });
    await new Promise((r) => setTimeout(r, Number(env("SCREENSHOT_DELAY") ?? 1500)));
    fs.writeFileSync(file, (await promptWindow.get()!.webContents.capturePage()).toPNG());
    log(`screenshot: ${file}`);
    hardExit();
  }
  if (view === "live" || view === "live:context") await recording.start({ title: "Họp tiến độ dự án tuần 48" });
  // "live:context": as if the context had been guessed (the card with its options), without an LLM.
  const rec = recording.session;
  if (view === "live:context" && rec) {
    const options = [
      { about: "Cuộc họp tiến độ dự án khách hàng ABC", score: 0.82 },
      { about: "Cuộc họp kế hoạch quý 1", score: 0.41 },
      { about: "Cuộc họp báo cáo kết quả tháng 11", score: 0.23 },
    ];
    rec.setAbout(options[0]!.about, true, options);
    liveContext.reset();
    liveTerms.update();
  }
  // "<id>:processing": as if its notes were being made, halfway (the steps checklist), without running anything.
  if (view.endsWith(":processing")) {
    const t0 = Date.now() - 95_000;
    const step = (key: string, title: string, a: number, b?: number, detail?: string) => ({
      key,
      title,
      detail,
      state: b === undefined ? ("running" as const) : ("done" as const),
      startedAt: t0 + a * 1000,
      endedAt: b === undefined ? undefined : t0 + b * 1000,
    });
    state.processing = {
      id: view.replace(/:.*$/, ""),
      stage: "",
      phase: "asr",
      steps: [
        step("asr", t("Load the speech recognition model"), 0, 4, state.asr.name),
        step("transcribe-me", t("Transcribe Me"), 4, 58, t("{done}/{total} chunks", { done: 12, total: 12 })),
        step("transcribe-them", t("Transcribe Them"), 58, undefined, t("{done}/{total} chunks", { done: 9, total: 30 })),
      ],
    };
    store.changed();
  }
  const obStep = parseOnboardingView(view);
  const win = appWindow.get()!;
  win.setBounds({ x: 40, y: 40, width: 1120, height: 720 });
  win.showInactive();
  await new Promise((r) => setTimeout(r, 400));
  if (obStep !== null) send("nav", { view: "onboarding", step: obStep });
  else if (view === "contacts" || view === "settings:voices") send("nav", { view: "contacts" });
  else if (view === "settings" || view.startsWith("settings:")) send("nav", { view: "settings", pane: view.split(":")[1] });
  else if ((view === "live" || view === "live:context") && state.recording) send("nav", { view: "meeting", id: state.recording.id });
  else if (view.startsWith("folder:")) send("nav", { view: "home", folder: view.slice(7) });
  else if (view === "terms") send("nav", { view: "terms" });
  else if (view) send("nav", { view: "meeting", id: view.replace(/:.*$/, ""), tab: view.split(":")[1] });
  // <PREFIX>_SCREENSHOT_DELAY=<ms>: e.g. let a live view (audio-mock) fill up first.
  await new Promise((r) => setTimeout(r, Number(env("SCREENSHOT_DELAY") ?? 1800)));
  // <PREFIX>_SCREENSHOT_CLICK=<css selector>[;<selector>…]: click these first (open a menu), in order.
  for (const sel of (env("SCREENSHOT_CLICK") ?? "").split(";").filter(Boolean)) {
    await win.webContents.executeJavaScript(`document.querySelector(${JSON.stringify(sel)})?.click()`);
    await new Promise((r) => setTimeout(r, 400));
  }
  fs.writeFileSync(file, (await win.webContents.capturePage()).toPNG());
  log(`screenshot: ${file}`);
  if (state.recording) await recording.stop();
  hardExit();
}

// ───────────────────────── app ─────────────────────────

/** Quitting for good, nothing is being recorded: windows may close, helpers stop. */
function leaving(): void {
  quitting = true;
  void lines.cancel();
  detect.stop();
  cloud?.engine.stop();
}

// audio-mock must never write fake meetings among the user's real ones.
if (audioMock && !env("RECORDINGS_DIR")) {
  console.error(`${APP.envPrefix}_AUDIO_MOCK needs ${APP.envPrefix}_RECORDINGS_DIR (a disposable folder).`);
  process.exit(2);
}

// Dev tools must never touch a running instance or the user's sessions:
// own userData (separate single-instance lock); the caller points
// <PREFIX>_RECORDINGS_DIR somewhere disposable.
if (isolated) app.setPath("userData", fs.mkdtempSync(path.join(app.getPath("temp"), `${APP.id}-dev-`)));
// <PREFIX>_HOME_DIR without a dev mode = a whole other app home (scripts/first-run.sh: a fresh
// first launch). Its Chromium data (lock, localStorage) goes there too, so it runs beside the user's app.
else if (env("HOME_DIR")) app.setPath("userData", path.join(appSupportDir(), "electron"));

if (!app.requestSingleInstanceLock()) {
  console.error(`${APP.name} is already running.`);
  app.quit();
} else {
  app.setName(APP.name);
  // Windows: notifications are shown under this id, once it is registered (scripts/make-bundle-windows.mjs, installer.nsi).
  if (process.platform === "win32") app.setAppUserModelId(appUserModelId());
  // Unset, About shows what the executable says: Electron's version when run from source. `version` "" = no build number (macOS).
  app.setAboutPanelOptions({
    applicationName: APP.name,
    applicationVersion: app.getVersion(),
    version: "",
    copyright: "© betaloop",
  });
  // Before `ready`: media elements stream (and seek in) a custom scheme only with these privileges.
  protocol.registerSchemesAsPrivileged([
    { scheme: AUDIO_SCHEME, privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true } },
  ]);
  app.on("second-instance", () => showWindow());
  app.on("activate", () => showWindow());
  if (MAC && !iconsShown(cfg.ui).dock) showInDock(false); // before a window shows
  app.on("browser-window-focus", () => {
    general.refresh();
    cloud?.account.focused();
    cloud?.engine.focused();
  });
  app.on("window-all-closed", () => {
    /* stays alive in the menu bar */
  });
  app.on("before-quit", (e) => {
    if (quitting) return;
    if (state.recording) {
      e.preventDefault();
      const choice = dialog.showMessageBoxSync({
        type: "warning",
        message: t("A meeting is being recorded."),
        detail: t(
          "Quitting stops the recording. What was recorded is kept, and you can continue it or create notes when you open the app again.",
        ),
        buttons: [t("Stop recording and quit"), t("Cancel")],
        defaultId: 1,
        cancelId: 1,
      });
      if (choice !== 0) return;
      quitting = true;
      cloud?.engine.stop();
      void recording.stop().finally(() => app.quit());
      return;
    }
    leaving();
  });
  // Notes being made stop here (made again when asked for): their child dies with the app, its model server must too.
  app.on("will-quit", () => {
    const model = reapModelServer(cfg.paths.runDir, [process.pid, ...cli.pids()]);
    if (model) log(`unloaded ${model}`);
  });

  void app.whenReady().then(async () => {
    applyLang();
    // The app crashed or was killed with a model loaded.
    const left = reapModelServer(cfg.paths.runDir);
    if (left) log(`unloaded ${left}, left in memory by a run that ended abruptly`);
    Menu.setApplicationMenu(Menu.buildFromTemplate(appMenuTemplate(menuActions)));
    folders.load();
    templates.load();
    state.llm = ai.llmInfo(); // now with the key saved in the app (safeStorage needs `ready`)
    const savedOb = prefs.read().onboarding;
    const ob = initialOnboarding(savedOb, { hadConfig, hasMeetings: !savedOb && !hadConfig && listMeetings(root()).length > 0 });
    if (ob !== savedOb) prefs.write({ onboarding: ob });
    state.onboarding = showOnboarding(ob, { isolated, forced: onboardingForced });
    if (state.onboarding) log(`onboarding: shown${onboardingForced ? " (forced)" : ""}`);
    general.refresh();
    migrateMeetings(cfg, log);
    terms.refresh();
    installIpc({
      cfg,
      configFile: userConfig,
      store,
      root,
      ai,
      models,
      recording,
      live,
      queue,
      detect,
      folders,
      templates,
      terms,
      liveTerms,
      liveContext,
      meetings,
      lines,
      prefs,
      general,
      update,
      cloudLlm,
      account: cloud?.account ?? null,
      feedback: cloud?.feedback ?? null,
      sync: cloud?.sync ?? null,
      syncEngine: cloud?.engine ?? null,
      notesFocus: (id) => {
        const left = notesFocus !== null && id === null;
        notesFocus = id;
        update.appChanged(); // a restart by itself waits for it
        if (left) cloud?.engine.edited(500);
      },
      profile,
      windows: { app: () => appWindow.get(), capture: () => captureWin, prompt: () => promptWindow.get() },
      promptSized: (w, h) => promptWindow.fit(w, h),
      send,
      meetingsChanged,
      languageChanged,
      onboarding: { probeSystemAudio, systemAudio: () => systemAudio, totalRam: fakeRamGb ? fakeRamGb * 2 ** 30 : os.totalmem() },
      audioMock: !!audioMock,
      isolated,
      log,
    });
    installAudioProtocol();
    desktop.installPermissions();
    captureWin = createCaptureWindow(windowOptions, (w) => {
      if (!recording.session) return;
      // Files live in the main process and stay open; reload and re-attach capture.
      // The gap is padded with silence by the aligner.
      w.webContents.once("did-finish-load", () => {
        const rec = recording.session;
        if (rec) void desktop.attach(rec.startEpochMs);
      });
      w.reload();
    });
    if (process.platform === "win32") {
      const gone = removeStaleShortcut({
        appData: app.getPath("appData"),
        appId: appUserModelId(),
        read: (f) => shell.readShortcutLink(f),
      });
      if (gone) log(`removed ${gone}: the taskbar took Electron's icon from it`);
    }
    // Opened by the system at login, or by an update nobody was watching: only the icon, no window in the user's way.
    const { startHidden } = prefs.read();
    if (startHidden) prefs.write({ startHidden: undefined });
    const quiet = openedAtLogin() || (!!startHidden && Date.now() - startHidden < 10 * 60_000);
    const win = appWindow.create({ show: !quiet || state.onboarding });
    showTray(!MAC || iconsShown(cfg.ui).menuBar);
    await Promise.all([
      new Promise<void>((r) => captureWin!.webContents.once("did-finish-load", () => r())),
      new Promise<void>((r) => win.webContents.once("did-finish-load", () => r())),
    ]);
    downloadChanged();
    store.changed();
    log(`${APP.name} ready; recordings: ${root()}; notes: ${cfg.paths.outputDir}`);
    log(`llm: ${state.llm.kind} (${state.llm.label})`);
    cloud?.account.start();
    // Dev runs (screenshots, selftest) never call out; <PREFIX>_UPDATE_URL checks there too, right away (test).
    if (env("UPDATE_URL")) await update.check();
    else if (cfg.update.check && !isolated) update.start();
    if (screenshot) return takeScreenshot(screenshot);
    if (selftestSec > 0) return selftest();
    if (cfg.meetingDetect.enabled) detect.start();
    autoDownloads = !isolated;
    autoDownload(); // not while the onboarding shows: its "models" step asks first
    recoverInterrupted(root(), log);
    await recoverCrashed();
  });
}
