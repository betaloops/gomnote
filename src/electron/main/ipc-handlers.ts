/**
 * Handlers of every call of the IPC contract (../ipc/contract.ts). App window only unless said otherwise;
 * arguments are validated (../ipc/main.ts) before a handler runs, and its result is type-checked against the
 * renderer's view. Handlers stay thin: they ask the user (dialogs), open Finder/the Trash, and call the use cases
 * in src/app/.
 */
import fs from "node:fs";
import path from "node:path";
import {
  app,
  clipboard,
  dialog,
  ipcMain,
  nativeTheme,
  shell,
  systemPreferences,
  type BrowserWindow,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
} from "electron";
import { APP, PRIVACY_URL, UPGRADE_URL } from "../../core/app.js";
import type { Profile } from "../../core/cloud.js";
import type { Config } from "../../core/config.js";
import { dictOf, isLangPref, lang, t } from "../../core/i18n/index.js";
import { isPromptAction } from "../../domain/meeting-detect/prompt.js";
import type { RecorderMessage } from "../../core/recorder.js";
import { SessionRepo } from "../../adapters/storage/sessions.js";
import { createFolder, isFolderId, renameFolder } from "../../domain/folders/folders.js";
import type { SetupSpeech } from "../ipc/views.js";
import { REC_CHANNEL, type IpcMethod } from "../ipc/contract.js";
import { handleIpc, installContractChannel, type Handler } from "../ipc/main.js";
import { isMeetingId, meetingDir } from "../../app/meetings.js";
import type { LineAssistant } from "../../app/line-ask.js";
import type { MeetingService } from "../../app/meeting-service.js";
import { writeMeetingDetect, writeSyncKind, writeUiLanguage } from "../../app/settings.js";
import { API_PROVIDERS } from "../../adapters/llm/apis.js";
import { CLAUDE_CODE_SETUP_URL } from "../../adapters/llm/claude-code/claude-code.js";
import type { AccountService } from "../../app/account.js";
import type { FeedbackService } from "../../app/feedback.js";
import type { SyncService } from "../../app/sync.js";
import type { SyncEngine } from "../../app/sync-engine.js";
import type { AiSettingsService } from "../../app/ai-settings.js";
import type { CloudLlm } from "../../app/cloud-llm.js";
import { type ModelManager, neededModels } from "../../app/models.js";
import { modelsSetup, planProvider } from "../../app/onboarding.js";
import { DISK_MARGIN } from "../../adapters/download.js";
import type { MeetingDetectController } from "../../app/meeting-detect.js";
import type { FolderService } from "../../app/folders.js";
import type { TemplateService } from "../../app/templates.js";
import { builtInTemplate } from "../../domain/prompts/templates.js";
import type { TermService } from "../../app/terms.js";
import type { LiveTermSuggester } from "../../app/live-terms.js";
import type { LiveContextGuesser } from "../../app/live-context.js";
import type { LiveWorker } from "../../app/live.js";
import type { PrefsFile } from "../../app/prefs.js";
import type { GeneralService } from "../../app/general.js";
import type { ProfileService } from "../../app/profile.js";
import type { ProcessingQueue } from "../../app/queue.js";
import type { RecordingController } from "../../app/recording.js";
import type { Store } from "../../app/store.js";
import type { UpdateService } from "../../app/update.js";
import { writePdf } from "./pdf.js";
import type { Send } from "./windows.js";

export interface IpcContext {
  cfg: Config;
  configFile: string;
  store: Store;
  root: () => string;
  ai: AiSettingsService;
  cloudLlm: CloudLlm | null;
  models: ModelManager;
  recording: RecordingController;
  live: LiveWorker;
  queue: ProcessingQueue;
  detect: MeetingDetectController;
  folders: FolderService;
  templates: TemplateService;
  terms: TermService;
  liveTerms: LiveTermSuggester;
  liveContext: Pick<LiveContextGuesser, "choose">;
  meetings: MeetingService;
  lines: LineAssistant;
  prefs: PrefsFile;
  general: GeneralService;
  update: UpdateService;
  account: AccountService | null;
  feedback: FeedbackService | null;
  sync: SyncService | null;
  syncEngine: SyncEngine | null;
  /** The meeting whose "My notes" has the cursor. */
  notesFocus: (id: string | null) => void;
  profile: ProfileService;
  /** The windows calls may come from (null = not open). */
  windows: { app: () => BrowserWindow | null; capture: () => BrowserWindow | null; prompt: () => BrowserWindow | null };
  /** The meeting-detection popup measured the bar it drew: fit its window to it. */
  promptSized: (width: number, height: number) => void;
  send: Send;
  meetingsChanged: () => void;
  /** Language setting saved (config + state): apply it; menus and windows follow if the language in use changed. */
  languageChanged: () => void;
  onboarding: {
    probeSystemAudio: () => Promise<"granted" | "denied" | "unknown">;
    systemAudio: () => "granted" | "denied" | "unknown";
    /** Memory of this computer, bytes. */
    totalRam: number;
  };
  audioMock: boolean;
  isolated: boolean;
  log: (m: string) => void;
}

export function installIpc(c: IpcContext): void {
  const { cfg, store } = c;
  const state = store.state;
  const root = c.root;
  const sender = (w: () => BrowserWindow | null) => (e: IpcMainEvent | IpcMainInvokeEvent) => {
    const win = w();
    return !!win && e.sender.id === win.webContents.id;
  };
  const fromUi = sender(c.windows.app);
  const fromCapture = sender(c.windows.capture);
  const fromPrompt = sender(c.windows.prompt);
  const handle = <K extends IpcMethod>(method: K, fn: Handler<K>) => handleIpc(method, fromUi, fn);
  const win = () => c.windows.app()!;
  const meeting = (id: unknown) => {
    if (!isMeetingId(id)) throw new Error("bad id");
    return id;
  };
  const recordingId = () => state.recording?.id;

  installContractChannel();
  ipcMain.on(REC_CHANNEL, (e, msg: RecorderMessage, pcm?: Float32Array) => {
    if (fromCapture(e)) c.recording.onMessage(msg, pcm);
  });

  // Preload, synchronously at window start: the UI language and its dictionary.
  ipcMain.on("i18n:get", (e) => {
    e.returnValue = { lang: lang(), dict: dictOf(lang()) };
  });

  // ── state, settings ──
  handle("setLanguage", (l) => {
    if (!isLangPref(l)) throw new Error("bad language");
    writeUiLanguage(c.configFile, l);
    cfg.ui.language = l;
    state.language = l;
    c.languageChanged();
  });
  // Off macOS the system draws the title bar, in the system's colours unless told otherwise.
  handle("setTheme", (theme) => {
    if (process.platform !== "darwin") nativeTheme.themeSource = theme;
  });
  handle("getLive", () => (state.recording ? c.live.segments : []));
  handle("getPartials", () => (state.recording ? c.live.partials : {}));
  handle("getState", () => {
    state.llm = c.ai.llmInfo(); // the model may have been installed since start
    return state;
  });
  handle("getSettings", () => {
    void c.cloudLlm?.load(); // what it brings comes with state.settingsRev
    return c.ai.settings();
  });
  handle("setProvider", (p) => {
    c.models.forget("llm"); // chosen instead of the model on its way
    return c.ai.setProvider(p);
  });
  handle("setKey", (p, raw) => c.ai.setKey(p, raw));
  handle("setModel", (p, raw) => c.ai.setModel(p, raw));
  handle("setCloudModel", (kind, raw) => c.ai.setCloudModel(kind, raw));
  handle("setClaudeCodeModel", (raw) => c.ai.setClaudeCodeModel(raw));
  handle("connectCustom", (kind, o) => c.ai.connectCustom(kind, o));
  handle("setCustomModel", (kind, raw) => c.ai.setCustomModel(kind, raw));
  handle("customModels", (kind) => c.ai.customModels(kind));
  handle("removeCustom", (kind) => c.ai.removeCustom(kind));
  handle("openClaudeCodeSetup", () => shell.openExternal(CLAUDE_CODE_SETUP_URL));
  handle("connectKey", (p, raw) => c.ai.connectKey(p, raw));
  handle("pasteKey", async (p) => c.ai.pasteKey(p, await clipboard.readText()));
  handle("openKeySite", (p) => shell.openExternal(`https://${p === "soniox" ? "console.soniox.com" : API_PROVIDERS[p].console}`));
  handle("testKey", (p) => c.ai.testKey(p));
  handle("setAsrEngine", (e) => {
    c.models.forget("whisper");
    return c.ai.setAsrEngine(e);
  });
  handle("setMeetingLanguage", (l) => c.ai.setMeetingLanguage(l));
  handle("setSummaryLanguage", (l) => c.ai.setSummaryLanguage(l));
  handle("setSonioxKey", (raw) => c.ai.setSonioxKey(raw));
  handle("testSonioxKey", () => c.ai.testSonioxKey());

  // ── models ──
  handle("listModels", () => c.models.list());
  handle("downloadModel", (id) => c.models.download(id));
  handle("cancelDownload", (id) => c.models.cancel(id));
  handle("deleteModel", (id) => c.models.remove(id));
  // Dev runs (screenshots…) never start the real multi-GB download.
  handle("ensureModels", () => (c.isolated ? c.models.list() : c.models.accept()));
  handle("setUpModels", (choice, start) => {
    if (c.isolated) return c.models.list();
    if (choice && choice.speech !== cfg.asr.engine) {
      c.models.forget("whisper");
      c.ai.setAsrEngine(choice.speech, { beforePro: true });
    }
    const provider = choice && planProvider(choice.text, cfg.llm.provider);
    if (provider && provider !== cfg.llm.provider) {
      c.models.forget("llm");
      c.ai.setProvider(provider, { beforePro: true });
    }
    const o = { localLlm: (choice?.text ?? setup().plan) !== "speech" };
    return start ? c.models.begin(o) : c.models.postpone(o);
  });
  handle("selectModel", (kind, id) => ({ ...c.models.select(kind, id), settings: c.ai.settings() }));
  handle("revealModels", async () => {
    fs.mkdirSync(cfg.paths.modelsDir, { recursive: true });
    await shell.openPath(cfg.paths.modelsDir);
  });
  const editProfile = (p: Partial<Profile>): { ok: boolean; error?: string } => {
    try {
      const saved = c.profile.set(p);
      c.account?.profileEdited(saved);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  };
  handle("setProfileName", (name) => ({ ...editProfile({ name }), name: cfg.profile.name }));
  handle("setProfileAbout", (about) => ({ ...editProfile({ about }), about: cfg.profile.about }));

  // ── meeting detection ──
  handleIpc("promptAnswer", fromPrompt, (a) => {
    if (!isPromptAction(a)) throw new Error("bad action");
    c.detect.answer(a);
  });
  handleIpc("promptSize", fromPrompt, (w, h) => c.promptSized(w, h));
  handle("setMeetingDetect", async (on) => {
    const enabled = on === true;
    writeMeetingDetect(c.configFile, enabled);
    cfg.meetingDetect.enabled = enabled;
    await c.detect.setEnabled(enabled);
    return state.meetingDetect;
  });

  handle("setGeneral", (key, on) => {
    try {
      c.general.set(key, on);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  });

  // ── onboarding (../../app/onboarding.ts): what is missing, the permissions, the privacy panes, done ──
  /** Windows has one switch for all desktop apps and never asks: whatever is not switched off is allowed. */
  const micAccess = () => {
    const s = systemPreferences.getMediaAccessStatus("microphone");
    return process.platform === "win32" && s !== "denied" && s !== "restricted" ? "granted" : s;
  };
  /** What the "models" step proposes on this computer. */
  const setup = () => {
    const p = cfg.llm.provider;
    const chosen = cfg.asr.engine;
    const s = c.ai.settings();
    const pending = (engine: SetupSpeech, localLlm = false) =>
      c.models.pendingBytes(neededModels({ ...cfg, asr: { ...cfg.asr, engine } }, { localLlm }));
    const base = pending("soniox");
    const withSpeech = pending("whisper-local");
    const models = c.models.list();
    return modelsSetup({
      totalRam: c.onboarding.totalRam,
      freeDisk: models.freeBytes,
      textModel: { name: models.llm.name, ramBytes: models.items.find((i) => i.id === models.llm.ref)?.ramBytes ?? 0 },
      diskMargin: DISK_MARGIN,
      bytes: { base, speech: withSpeech - base, text: pending("whisper-local", true) - withSpeech },
      downloading: c.models.downloadingLarge(),
      settled: c.models.settled() || chosen === "openai-compatible" || p === "custom",
      speech: chosen === "openai-compatible" ? "whisper-local" : chosen,
      service: p === "local" || p === "auto" || p === "custom" ? null : p,
      sonioxKey: s.asr.sonioxKey.source !== null,
      noOwnSpeech: !!s.cloud?.noSpeech,
      claudeFound: s.claudeCode.command !== null,
    });
  };
  handle("onboardingInfo", () => ({
    mic: c.audioMock ? "granted" : micAccess(),
    audio: c.audioMock ? "granted" : c.onboarding.systemAudio(),
    // Meetings exist = recorded before = macOS has asked already.
    audioAsked: !!c.prefs.read().systemAudioAsked || new SessionRepo(root()).list().length > 0,
    models: setup(),
  }));
  handle("probeSystemAudio", () => c.onboarding.probeSystemAudio());
  handle("askBrowsers", () => c.detect.browserAccess());
  handle("askMic", async () => {
    // Dev runs never trigger the macOS question (it would be attributed to whatever launched them).
    // Windows has no such question (askForMediaAccess is macOS only): the status comes from Privacy settings.
    if (process.platform === "darwin" && !c.isolated && systemPreferences.getMediaAccessStatus("microphone") === "not-determined") {
      const ok = await systemPreferences.askForMediaAccess("microphone");
      c.log(`microphone access (onboarding): ${ok ? "granted" : "denied"}`);
    }
    return micAccess();
  });
  handle("openPrivacy", (pane) => {
    if (process.platform === "win32") {
      // Only the microphone has a privacy switch on Windows. Loopback needs no permission: it fails without an output
      // device. There is no Automation.
      if (pane !== "mic" && pane !== "audio" && pane !== "automation") throw new Error("bad pane");
      return shell.openExternal(pane === "mic" ? "ms-settings:privacy-microphone" : "ms-settings:sound");
    }
    const anchor =
      pane === "mic"
        ? "Privacy_Microphone"
        : pane === "audio"
          ? "Privacy_ScreenCapture"
          : pane === "automation"
            ? "Privacy_Automation"
            : null;
    if (!anchor) throw new Error("bad pane");
    return shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${anchor}`);
  });
  // The link main got from latest.json (https only, domain/update/release.ts), never one from the renderer.
  handle("openUpdate", async () => {
    const r = c.update.available;
    if (r) await shell.openExternal(r.url);
  });
  handle("installUpdate", () => c.update.restart());
  handle("dismissUpdate", () => c.update.dismiss());
  handle("signIn", () => c.account?.signIn());
  handle("cancelSignIn", () => c.account?.cancelSignIn());
  handle("greeted", () => c.account?.greeted());
  handle("signOut", () => c.account?.signOut());
  handle("openUpgrade", async (feature) => {
    c.account?.upgradeOpened();
    await shell.openExternal(feature ? `${UPGRADE_URL}?feature=${feature}` : UPGRADE_URL);
  });
  handle("openPrivacyPage", () => shell.openExternal(PRIVACY_URL));
  handle("sendFeedback", async (f) => {
    if (!c.feedback) throw new Error("no server in this build");
    const error = await c.feedback.send(f);
    return error ? { ok: false, error } : { ok: true };
  });
  const sync = () => {
    if (!c.sync) throw new Error("no server in this build");
    return c.sync;
  };
  handle("syncAsked", () => c.sync?.asked());
  handle("syncDismiss", () => c.sync?.dismiss());
  handle("setSyncKind", (kind, on) => {
    writeSyncKind(c.configFile, kind, on);
    cfg.sync[kind] = on;
    if (state.sync) state.sync = { ...state.sync, kinds: { ...cfg.sync } };
    store.changed();
    c.syncEngine?.choiceChanged();
  });
  handle("syncStart", () => sync().start());
  handle("syncConfirm", () => sync().confirm());
  handle("syncEnter", (code) => sync().enter(code));
  handle("syncStartOver", () => sync().startOver());
  handle("syncCancel", () => c.sync?.cancel());
  handle("syncCode", async (fresh) => {
    if (fresh) await c.sync?.check();
    return c.sync?.code() ?? null;
  });
  handle("syncChangeCode", () => sync().changeCode());
  handle("syncComputers", () => sync().computers());
  /** Asks, then does it. */
  const sure = async (message: string, detail: string, button: string, run: () => Promise<string | null>) => {
    const { response } = await dialog.showMessageBox(win(), {
      type: "warning",
      message,
      detail,
      buttons: [button, t("Cancel")],
      defaultId: 1,
      cancelId: 1,
    });
    if (response !== 0) return { ok: false, canceled: true };
    const error = await run();
    return error ? { ok: false, error } : { ok: true };
  };
  handle("syncRemove", (id, name) =>
    sure(
      t("Remove “{name}”?", { name }),
      t(
        "It is signed out and can no longer sync. What is already on it stays there. If someone else may have it, make a new recovery code as well.",
      ),
      t("Remove"),
      () => sync().remove(id),
    ),
  );
  handle("syncTurnOff", () =>
    sure(
      t("Turn off sync on this computer?"),
      t(
        "Everything on this computer stays, and so does what is on the server and on your other computers. Meetings you delete here while sync is off come back when you turn it on again.",
      ),
      t("Turn off"),
      async () => {
        await sync().turnOff();
        return null;
      },
    ),
  );
  handle("syncDeleteAll", () =>
    sure(
      t("Delete all synced data?"),
      t(
        "Everything is deleted from the server right away, and sync ends on all your computers. What is on each computer stays. Meetings that are only on the server, also recently deleted ones, are lost.",
      ),
      t("Delete"),
      () => sync().deleteAll(),
    ),
  );
  handle("saveSyncCode", async () => {
    const code = sync().code();
    const a = c.account?.view;
    if (!code || a?.state !== "signed-in") return { ok: false };
    const title = t("{app} recovery code", { app: APP.name });
    const r = await dialog.showSaveDialog(win(), { title, defaultPath: path.join(app.getPath("documents"), `${title}.txt`) });
    if (r.canceled || !r.filePath) return { ok: false, canceled: true };
    const about = t("With this code, a new computer can read the synced meetings of {email}. Keep it where only you can read it.", {
      email: a.email,
    });
    fs.writeFileSync(r.filePath, `${title}\n\n${code}\n\n${about}\n`, { mode: 0o600 });
    return { ok: true };
  });
  handle("finishOnboarding", () => {
    c.prefs.write({ onboarding: "done" });
    state.onboarding = false;
    store.changed();
    if (!c.isolated) c.models.ensure(); // what the "models" step agreed to; put off or skipped there = only the small ones
  });

  // ── recording ──
  handle("start", (o) => c.recording.start({ title: String(o?.title ?? ""), folder: isFolderId(o?.folder) ? o.folder : undefined }));
  handle("stop", () => c.recording.stop());
  handle("continueRecording", (id) => c.meetings.continueRecording(meeting(id)));

  // ── meetings (../../app/meeting-service.ts; here: the questions asked first, Finder, Trash) ──
  const ms = c.meetings;
  handle("listMeetings", () => ms.list());
  handle("getMeeting", (id) => ms.view(meeting(id)));
  /**
   * Ask before making a note's notes again. "summary" ("Tóm tắt lại"): only the summary, from the transcript it has;
   * "fresh" ("Tạo lại ghi chú"): the whole ASR + summary. The first notes of a meeting ask nothing.
   */
  /**
   * `template`: picked with "Tóm tắt lại" / "Tạo lại ghi chú" (unset = the meeting's now); it becomes the meeting's own
   * only once the user confirms. `confirmed`: what else to save then; false = stop.
   */
  const rerun = async (id: unknown, mode: "fresh" | "summary", template?: string, confirmed = () => true): Promise<boolean> => {
    const m = meeting(id);
    if (recordingId() === m) return false;
    const useTemplate = () => !template || ms.setTemplate(m, template).ok;
    const plan = ms.reprocessPlan(m, template);
    if (!plan) return mode === "fresh" && useTemplate() && ms.firstNotes(m);
    const { model } = plan;
    if (mode === "summary" && !model) {
      await dialog.showMessageBox(win(), {
        type: "info",
        message: t("No language model to summarize with"),
        detail: t("{reason}. Set one up in AI model settings, then summarize again.", { reason: plan.reason }),
      });
      return false;
    }
    const modelText = model?.startsWith("local:") ? t("{model} (on-device)", { model: model.slice(6) }) : model;
    const detail = [
      mode === "summary"
        ? t("Summarizes the transcript the notes already have, without transcribing the recording again.")
        : t("Transcribes the whole recording again, then summarizes it again; this can take a few minutes."),
      !model
        ? t("No language model ({reason}): only the transcript is recreated, without a summary.", { reason: plan.reason })
        : plan.replaces
          ? t(
              "The current {model} summary with this template will be replaced by a new one (ticks on identical “Action items” are kept). Versions from other models or templates are kept.",
              { model: modelText! },
            )
          : t("Summarize with {model}. Earlier versions are kept so you can switch back.", { model: modelText! }),
      t("Template: {name}", { name: state.templates.find((x) => x.id === plan.template)?.name ?? plan.template }),
    ].join("\n\n");
    const { response } = await dialog.showMessageBox(win(), {
      type: "question",
      message:
        mode === "summary"
          ? t("Summarize “{title}” again?", { title: plan.title })
          : t("Recreate the notes of “{title}”?", { title: plan.title }),
      detail,
      buttons: [mode === "summary" ? t("Summarize again") : t("Recreate notes"), t("Cancel")],
      defaultId: 0,
      cancelId: 1,
    });
    return response === 0 && confirmed() && useTemplate() && ms.reprocess(m, mode);
  };
  handle("process", (id, template) => rerun(id, "fresh", template));
  handle("resummarize", (id, template) => rerun(id, "summary", template));
  // Several people share the mic: notes that exist are made again, once the user agrees; the choice is kept only then.
  handle("setSharedMic", async (id, on) => {
    const m = meeting(id);
    if (!ms.get(m)?.notePath) return ms.setSharedMic(m, on);
    let r: { ok: boolean; error?: string } | null = null;
    await rerun(m, "fresh", undefined, () => {
      r = ms.setSharedMic(m, on);
      return r.ok;
    });
    return r ?? { ok: false, canceled: true };
  });
  handle("rename", (id, title) => {
    ms.rename(meeting(id), String(title ?? ""));
    return true;
  });
  // "Ghi chú của tôi": typed by the user, saved as they type (debounced in the renderer).
  handle("saveNotes", (id, text, was) => {
    const saved = ms.saveMyNotes(meeting(id), String(text ?? ""), was);
    if (state.recording?.id === id) c.liveTerms.update(); // a term typed in the notes is offered at once
    return saved;
  });
  handle("notesFocus", (id) => c.notesFocus(id && meeting(id)));
  // The context guessed from the first minutes: the user picks another one, or none.
  handle("chooseAbout", (id, i) => (state.recording?.id === id ? c.liveContext.choose(i) : { ok: false, error: "not recording" }));
  handle("trash", async (id) => {
    const m = meeting(id);
    if (!ms.canTrash(m)) return false;
    const title = ms.get(m)?.title ?? m;
    const { response } = await dialog.showMessageBox(win(), {
      type: "warning",
      message: t("Move “{title}” to the Trash?", { title }),
      detail: ms.isSynced(m)
        ? t(
            "The meeting is deleted on all your computers, including the recording on the computer that has it. Each moves its files to its Trash. For 30 days you can bring the notes back in Settings → Sync → Recently deleted.",
          )
        : t("This meeting's recording and notes will be moved to the Trash. You can restore them from there."),
      buttons: [t("Move to Trash"), t("Cancel")],
      defaultId: 1,
      cancelId: 1,
    });
    if (response !== 0) return false;
    if (!ms.canTrash(m)) return false; // a run started while the question was open
    await ms.trash(m, (f) => shell.trashItem(f));
    return true;
  });
  handle("setLocalOnly", async (id, on) => {
    const m = meeting(id);
    const synced = ms.isSynced(m);
    if (on && (synced || ms.wasSynced(m))) {
      const { response } = await dialog.showMessageBox(win(), {
        type: "warning",
        message: t("Keep “{title}” only on this computer?", { title: ms.get(m)?.title ?? m }),
        detail: synced
          ? t(
              "It is deleted from the server right away, and your other computers move their copy to the Trash. What is on this computer stays.",
            )
          : t(
              "The server and your other computers still have it. When you turn on sync here again, it is deleted from the server, and your other computers move their copy to the Trash.",
            ),
        buttons: [t("Keep only here"), t("Cancel")],
        defaultId: 1,
        cancelId: 1,
      });
      if (response !== 0) return { ok: false, canceled: true };
    }
    return ms.setLocalOnly(m, on);
  });
  handle("deletedMeetings", () => c.syncEngine?.deleted() ?? []);
  handle("restoreMeeting", async (uid) => {
    const error = await c.syncEngine?.restore(uid);
    return error ? { ok: false, error } : { ok: true };
  });
  handle("syncOthers", () => c.syncEngine?.include());
  handle("openNote", (id) => {
    const n = ms.get(meeting(id))?.notePath;
    return n ? shell.openPath(n) : "";
  });
  handle("reveal", (id) => {
    const d = ms.get(meeting(id));
    shell.showItemInFolder(d?.notePath ?? path.join(meetingDir(root(), meeting(id)), "session.json"));
  });
  handle("openLog", (id) => shell.openPath(path.join(meetingDir(root(), meeting(id)), "pipeline.log")));
  handle("nameSpeaker", (id, speakerId, name) => ms.nameSpeaker(meeting(id), String(speakerId), String(name ?? "")));
  handle("setTodo", (id, index, done, text) => ms.setTodo(meeting(id), Number(index), done === true, text));
  handle("editSummary", (id, edit) => ms.editSummary(meeting(id), edit));
  handle("undoSummary", (id) => ms.undoSummary(meeting(id)));
  handle("askLine", (id, at, ask) => c.lines.ask(meeting(id), at, ask));
  handle("cancelAskLine", () => c.lines.cancel());
  handle("selectSummary", (id, index) => ms.selectSummary(meeting(id), Number(index)));
  handle("compare", (id, other) => ms.compare(meeting(id), Number(other)));
  handle("speakerClip", (id, speakerId) => ms.speakerClip(meeting(id), String(speakerId)));
  handle("exportAudio", async (id) => {
    const p = ms.exportPlan(meeting(id));
    if (!p.ok) return p;
    const { plan } = p;
    const r = await dialog.showSaveDialog(win(), {
      title: t("Export recording"),
      defaultPath: path.join(app.getPath("downloads"), `${plan.name}.${plan.ext}`),
      filters: [{ name: plan.imported ? t("Audio") : t("AAC audio (.m4a)"), extensions: [plan.ext] }],
    });
    if (r.canceled || !r.filePath) return { ok: false, canceled: true };
    c.send("toast", t("Exporting the recording…"));
    return ms.exportAudio(plan, r.filePath);
  });
  handle("exportPdf", async (id, parts) => {
    const p = ms.pdfPage(meeting(id), parts);
    if (!p.ok) return p;
    const r = await dialog.showSaveDialog(win(), {
      title: t("Export PDF"),
      defaultPath: path.join(app.getPath("downloads"), `${p.page.name}.pdf`),
      filters: [{ name: "PDF", extensions: ["pdf"] }],
    });
    if (r.canceled || !r.filePath) return { ok: false, canceled: true };
    try {
      await writePdf(p.page, r.filePath);
      return { ok: true, path: r.filePath };
    } catch (e) {
      return { ok: false, error: t("Could not export: {error}", { error: (e as Error).message }) };
    }
  });

  // ── folders (teams / departments) ──
  handle("createFolder", (name) => {
    const r = c.folders.edit((list) => createFolder(list, String(name ?? "")));
    return r.ok ? { ok: true, folder: r.value } : r;
  });
  handle("renameFolder", (id, name) => {
    if (!isFolderId(id)) throw new Error("bad folder id");
    const r = c.folders.edit((list) => renameFolder(list, id, String(name ?? "")));
    return r.ok ? { ok: true } : r;
  });
  handle("deleteFolder", async (id) => {
    if (!isFolderId(id)) throw new Error("bad folder id");
    const f = c.folders.list.find((x) => x.id === id);
    if (!f) return false;
    const n = ms.inFolder(id);
    const { response } = await dialog.showMessageBox(win(), {
      type: "warning",
      message: t("Delete the folder “{name}”?", { name: f.name }),
      detail: n ? t("The {n} meetings in this folder move to “Unfiled”. No meeting is deleted.", { n }) : t("The folder is empty."),
      buttons: [t("Delete folder"), t("Cancel")],
      defaultId: 1,
      cancelId: 1,
    });
    if (response !== 0) return false;
    return ms.deleteFolder(id);
  });
  handle("setFolder", (id, folder) => {
    if (folder !== null && !isFolderId(folder)) return { ok: false, error: t("Folder not found (just deleted?).") };
    const r = ms.setFolder(meeting(id), folder);
    if (state.recording?.id === id) c.liveTerms.update(); // the folder name is a hint for the context guess
    return r;
  });

  handle("setTemplate", (id, template) => ms.setTemplate(meeting(id), template));
  handle("dismissTemplateSuggest", (id) => ms.dismissTemplateSuggest(meeting(id)));
  handle("setFolderTemplate", (id, template) => {
    if (!isFolderId(id)) throw new Error("bad folder id");
    return ms.setFolderTemplate(id, template);
  });

  // ── the user's own summary templates ──
  handle("getTemplate", (id, copy) => c.templates.draft(id, !!copy));
  handle("saveTemplate", (draft) => {
    const r = c.templates.save(draft, draft.id);
    if (r.ok) c.meetingsChanged(); // template names in the meeting views
    return r;
  });
  handle("deleteTemplate", async (id) => {
    const tpl = c.templates.own.find((x) => x.id === id);
    if (!tpl) return false;
    const builtIn = !!builtInTemplate(id);
    const { response } = await dialog.showMessageBox(win(), {
      type: "warning",
      message: builtIn
        ? t("Restore the template “{name}” as the app made it?", { name: tpl.name })
        : t("Delete the template “{name}”?", { name: tpl.name }),
      detail: builtIn
        ? t("Your changes to it are removed. Folders and meetings that use it keep it. Notes already made are kept.")
        : t("Folders and meetings that use it go back to their default template. Notes already made are kept."),
      buttons: [builtIn ? t("Restore") : t("Delete template"), t("Cancel")],
      defaultId: 1,
      cancelId: 1,
    });
    if (response !== 0) return false;
    const r = c.templates.delete(id);
    if (!r.ok) {
      void dialog.showMessageBox(win(), { type: "error", message: r.error });
      return false;
    }
    c.meetingsChanged();
    return true;
  });

  // ── voices ──
  handle("listVoices", () => ms.listVoices());
  handle("deleteVoice", (vid) => ms.deleteVoice(String(vid)));
  handle("listContacts", () => ms.listContacts());
  handle("contactClip", (vid) => ms.contactClip(vid));
  handle("editContact", (vid, patch) => ms.editContact(String(vid), patch));
  handle("copy", (text) => clipboard.writeText(String(text ?? "")));

  // ── terms (mục "Thuật ngữ") ──
  handle("getTerms", () => c.terms.view());
  handle("addTerm", (term) => c.terms.addTerm(term));
  handle("removeTerm", (term) => c.terms.removeTerm(term));
  handle("acceptTerm", (key, term) => c.terms.accept(key, term));
  handle("dismissTerm", (key, term) => c.terms.dismiss(key, term));
  handle("confirmTermVariant", (key, term, like) => c.terms.confirmVariant(key, term, like));
  handle("unignoreTerm", (term) => c.terms.unignore(term));
  handle("useLiveTerm", (key) => c.liveTerms.use(key));
  handle("dismissLiveTerm", (key) => c.liveTerms.dismiss(key));
  handle("rejectLiveTerm", (key) => c.liveTerms.reject(key));
  handle("laterLiveTerm", (key) => c.liveTerms.later(key));
}
