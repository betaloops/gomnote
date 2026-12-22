/**
 * Meeting detection (src/{domain,adapters}/meeting-detect/) in the app: the mic-watch helper, the status in Cài đặt
 * (AppState.meetingDetect) and the popup (step 2: "Ghi âm?" on start / "Dừng ghi?" on end; prompt.ts decides).
 * The popup only asks: recording and stopping go through the callbacks. The window itself is the caller's
 * (`PromptUi`), so this is testable without Electron.
 */
import { APP } from "../core/app.js";
import { t } from "../core/i18n/index.js";
import type { DetectEvent, DetectorOptions } from "../domain/meeting-detect/detector.js";
import type { TabsResult } from "../adapters/meeting-detect/browser.js";
import { nextPrompt, type Prompt, type PromptAction } from "../domain/meeting-detect/prompt.js";
import type { MicWatchHandlers, WebOptions } from "../adapters/meeting-detect/watch.js";
import type { Config } from "../core/config.js";
import type { Store } from "./store.js";

/** What the controller needs of MicWatch (tests pass a fake). */
export interface Watch {
  readonly detector: { holding(): { app: string; since: number; confirmed: boolean }[] };
  start(): void;
  stop(): void;
}

export interface PromptUi {
  show(p: Prompt): void;
  hide(): void;
}

export type WebError = { browser: string; denied: boolean; error: string };

export interface DetectDeps {
  store: Store;
  config: () => Config["meetingDetect"];
  micWatchBin: () => string;
  createWatch: (bin: string, opts: DetectorOptions, h: MicWatchHandlers, web: WebOptions) => Watch;
  readTabs: (appId: string, timeoutMs: number) => Promise<TabsResult>;
  appRunning: (appId: string) => Promise<boolean>;
  /** Reading tabs asks the system's permission (macOS Automation): ask while in Cài đặt / onboarding. False on Windows. */
  webPermission: boolean;
  ui: PromptUi;
  /** Dev runs (screenshots, self-test): detect and log, never show the popup. */
  quiet: boolean;
  /** "Ghi âm" in the popup (not recording, not busy). */
  record: () => void;
  /** "Dừng ghi" in the popup. */
  stopRecording: () => void;
  log: (m: string) => void;
}

const off = (web: boolean, webPermission: boolean) => ({ enabled: false, error: null, webError: null, holding: [], web, webPermission });

function webErrorText(e: WebError): string {
  return e.denied
    ? t("Not allowed to read {browser} tabs: open System Settings → Privacy & Security → Automation and turn on {browser} for {app}.", {
        browser: e.browser,
        app: APP.name,
      })
    : t("Could not read {browser} tabs: {error}", { browser: e.browser, error: e.error });
}

export class MeetingDetectController {
  private watch: Watch | null = null;
  private current: Prompt | null = null;

  constructor(private readonly d: DetectDeps) {}

  private get state() {
    return this.d.store.state;
  }

  /** The question on screen, if any. */
  get prompt(): Prompt | null {
    return this.current;
  }

  showPrompt(p: Prompt): void {
    this.current = p;
    this.d.ui.show(p);
  }

  hidePrompt(): void {
    this.current = null;
    this.d.ui.hide();
  }

  /** A recording started / stopped some other way (button, ⌘N, tray): its question is moot. */
  recordingStarted(): void {
    if (this.current?.kind === "start") this.hidePrompt();
  }

  recordingStopped(): void {
    if (this.current?.kind === "stop") this.hidePrompt();
  }

  answer(a: PromptAction): void {
    const p = this.current;
    this.hidePrompt();
    if (!p) return;
    this.d.log(`meeting-detect: ${p.app} → ${a}`);
    if (a === "record" && !this.state.recording && !this.state.busy) this.d.record();
    if (a === "stop") this.d.stopRecording();
  }

  start(): void {
    this.stop();
    const md = this.d.config();
    this.state.meetingDetect = {
      enabled: true,
      error: null,
      webError: null,
      holding: [],
      web: md.browsers.length > 0,
      webPermission: this.d.webPermission,
    };
    // 30s: the first read of a browser may wait on macOS's Automation question.
    const web: WebOptions = { browsers: md.browsers, meetings: md.webMeetings, readTabs: (id) => this.d.readTabs(id, 30_000) };
    const opts: DetectorOptions = { apps: md.apps, minMs: md.minSec * 1000, endGraceMs: md.endGraceSec * 1000 };
    const w: Watch = this.d.createWatch(
      this.d.micWatchBin(),
      opts,
      {
        onEvent: (e: DetectEvent) => {
          this.d.log(
            `meeting-detect: ${e.app} ${e.type === "start" ? "started" : "ended"} (mic since ${new Date(e.since).toISOString().slice(11, 19)})`,
          );
          if (this.watch !== w || this.d.quiet) return;
          const next = nextPrompt(e, { recording: !!this.state.recording, busy: !!this.state.busy, current: this.current });
          if (next) this.showPrompt(next);
          else if (next === null) this.hidePrompt();
        },
        onChange: () => {
          if (this.watch !== w) return;
          this.state.meetingDetect.holding = w.detector.holding();
          this.d.store.changed();
        },
        onError: (msg) => {
          if (this.watch !== w) return;
          this.d.log(`meeting-detect: ${msg}`);
          this.watch = null;
          this.state.meetingDetect = { ...this.state.meetingDetect, error: msg, holding: [] };
          this.d.store.changed();
        },
        onWebError: (e) => {
          if (this.watch !== w) return;
          if (e) this.d.log(`meeting-detect: ${e.browser} tabs: ${e.error}`);
          this.state.meetingDetect.webError = e ? webErrorText(e) : null;
          this.d.store.changed();
        },
      },
      web,
    );
    this.watch = w;
    w.start();
  }

  stop(): void {
    this.hidePrompt();
    this.watch?.stop();
    this.watch = null;
    this.state.meetingDetect = off(this.d.config().browsers.length > 0, this.d.webPermission);
  }

  /** Cài đặt switch: saved by the caller; on = ask the browsers first (their Automation question now, not mid-meeting). */
  async setEnabled(on: boolean): Promise<void> {
    if (!on) {
      this.stop();
      this.d.store.changed();
      return;
    }
    const err = await this.askBrowserPermission();
    this.start();
    this.state.meetingDetect.webError = err;
    this.d.store.changed();
  }

  /**
   * Turning detection on in Cài đặt: ask every browser for its tabs now, so macOS shows its "Automation"
   * question while the user is in Cài đặt, not in the middle of a meeting. (On by default, a user who never
   * touches the switch gets it the first time a browser meeting starts.)
   * Browsers not installed fail to compile the script: skipped; not running: return "" untouched.
   */
  async askBrowserPermission(): Promise<string | null> {
    if (!this.d.webPermission) return null;
    for (const b of this.d.config().browsers) {
      const r = await this.d.readTabs(b.app, 60_000);
      if (!r.ok && r.denied) return webErrorText({ browser: b.name, ...r });
    }
    return null;
  }

  /** Onboarding: read the tabs of every open browser once, so macOS asks its Automation question now. */
  async browserAccess(): Promise<{ browser: string; ok: boolean; denied: boolean }[]> {
    const out: { browser: string; ok: boolean; denied: boolean }[] = [];
    if (!this.d.webPermission) return out;
    for (const b of this.d.config().browsers) {
      if (!(await this.d.appRunning(b.app))) continue;
      const r = await this.d.readTabs(b.app, 60_000);
      out.push({ browser: b.name, ok: r.ok, denied: !r.ok && r.denied });
    }
    const bad = out.find((x) => x.denied);
    this.state.meetingDetect.webError = bad ? webErrorText({ browser: bad.browser, denied: true, error: "" }) : null;
    this.d.store.changed();
    return out;
  }
}
