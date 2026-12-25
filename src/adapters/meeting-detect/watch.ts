/**
 * Runs tools/mic-watch (vendor/mic-watch; Windows: tools/mic-watch/windows, vendor/mic-watch.exe) as a child process
 * and feeds a MeetingDetector. Both helpers print the same JSON lines.
 * Plain Node (no Electron): the app starts it when `meetingDetect.enabled`.
 * The helper exits when its stdin closes, so it never outlives us.
 *
 * Browsers (step 3, `web` set): while a known browser is on the mic, its tab URLs are read every
 * WEB_POLL_MS (a Meet tab may open after the browser took the mic, e.g. from the lobby).
 */
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import readline from "node:readline";
import { browserOf, readTabs, webMeetingOf, type Browser, type TabsResult, type WebMeeting } from "./browser.js";
import {
  MeetingDetector,
  parseMicLine,
  type DetectEvent,
  type DetectorOptions,
  type MicApp,
} from "../../domain/meeting-detect/detector.js";
import { t as tr } from "../../core/i18n/index.js";

const WEB_POLL_MS = 5000;
/** mic-watch poll and detector tick: the popup lags the mic by at most this (plus minSec / endGraceSec). */
const POLL_MS = 250;

export interface MicWatchHandlers {
  onEvent(e: DetectEvent): void;
  /** Something changed (an app took or released the mic): status lines may redraw. */
  onChange(): void;
  /** The helper is gone (missing, crashed, CoreAudio refused); detection is off until restarted. */
  onError(msg: string): void;
  /** Reading a browser's tabs failed (null = it works again). denied = Automation permission. */
  onWebError?(e: { browser: string; denied: boolean; error: string } | null): void;
}

export interface WebOptions {
  browsers: readonly Browser[];
  meetings: readonly WebMeeting[];
  /** Tests inject a fake; default asks the browser with osascript (macOS; the app passes browser-windows.ts on Windows). */
  readTabs?: (appId: string) => Promise<TabsResult>;
}

export class MicWatch {
  readonly detector: MeetingDetector;
  private child: ChildProcess | null = null;
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;
  private mic: MicApp[] = [];
  private web: string[] = [];
  private webTimer: NodeJS.Timeout | null = null;
  private webBusy = false;
  private webFailed = false;
  /**
   * Browser app → the web meeting it last showed, for reads that see only the tab in front (`activeOnly`, Windows):
   * kept while that browser holds the mic, so switching to another tab mid-meeting does not end it.
   */
  private sticky = new Map<string, string>();

  constructor(
    private readonly bin: string,
    opts: DetectorOptions,
    private readonly h: MicWatchHandlers,
    private readonly webOpts: WebOptions | null = null,
  ) {
    this.detector = new MeetingDetector(opts);
  }

  start(): void {
    if (!fs.existsSync(this.bin)) {
      const cmd = process.platform === "win32" ? "node tools/mic-watch/build-windows.mjs" : "./tools/mic-watch/build.sh";
      this.h.onError(tr("The helper {bin} is missing: run {cmd}", { bin: this.bin, cmd }));
      return;
    }
    const child = spawn(this.bin, ["--interval", String(POLL_MS)], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    this.child = child;
    let lastErr = "";
    readline.createInterface({ input: child.stdout! }).on("line", (line) => {
      const m = parseMicLine(line);
      if (!m) return;
      if (m.t === "error") {
        lastErr = m.msg;
        return;
      }
      this.onMic(m.apps);
    });
    child.stderr!.on("data", (d: Buffer) => (lastErr = d.toString().trim().split("\n").at(-1) ?? lastErr));
    child.on("error", (e) => (lastErr = e.message));
    child.on("exit", (code, sig) => {
      this.child = null;
      this.clearTimers();
      if (!this.stopped) this.h.onError(lastErr || tr("mic-watch exited ({code})", { code: String(sig ?? code) }));
    });
    this.timer = setInterval(() => this.emit(this.detector.tick(Date.now())), POLL_MS);
  }

  stop(): void {
    this.stopped = true;
    this.clearTimers();
    this.child?.stdin?.end();
    this.child?.kill();
    this.child = null;
  }

  /** Feed a mic snapshot (from the helper; tests call it directly). */
  onMic(apps: MicApp[]): void {
    this.mic = apps;
    const on = new Set(this.browsersOnMic().map((b) => b.app));
    for (const app of this.sticky.keys()) if (!on.has(app)) this.sticky.delete(app);
    if (!on.size) this.web = [];
    this.emit(this.detector.update(this.mic, Date.now(), this.web));
    this.h.onChange();
    this.scheduleWeb(0);
  }

  private browsersOnMic(): Browser[] {
    if (!this.webOpts) return [];
    const out = new Map<string, Browser>();
    for (const m of this.mic) {
      const b = browserOf(this.webOpts.browsers, m.bundle);
      if (b) out.set(b.app, b);
    }
    return [...out.values()];
  }

  private scheduleWeb(delay: number): void {
    if (this.webTimer) clearTimeout(this.webTimer);
    this.webTimer = null;
    if (this.stopped || !this.browsersOnMic().length) return;
    this.webTimer = setTimeout(() => void this.pollWeb(), delay);
  }

  private async pollWeb(): Promise<void> {
    if (this.webBusy || !this.webOpts) return;
    this.webBusy = true;
    try {
      const read = this.webOpts.readTabs ?? readTabs;
      const found = new Set<string>();
      let failure: { browser: string; denied: boolean; error: string } | null = null;
      for (const b of this.browsersOnMic()) {
        const r = await read(b.app);
        if (!r.ok) {
          failure ??= { browser: b.name, denied: r.denied, error: r.error };
          continue;
        }
        const seen = webMeetingOf(this.webOpts.meetings, r.urls);
        if (seen && r.activeOnly) this.sticky.set(b.app, seen);
        const name = seen ?? (r.activeOnly ? this.sticky.get(b.app) : undefined);
        if (name) found.add(name);
      }
      if (this.stopped) return;
      if (failure || this.webFailed) this.h.onWebError?.(failure);
      this.webFailed = !!failure;
      // Browsers may have released the mic while we asked.
      const web = this.browsersOnMic().length ? [...found].sort() : [];
      if (web.join("\n") !== this.web.join("\n")) {
        this.web = web;
        this.emit(this.detector.update(this.mic, Date.now(), this.web));
        this.h.onChange();
      }
    } finally {
      this.webBusy = false;
      this.scheduleWeb(WEB_POLL_MS);
    }
  }

  private emit(ev: DetectEvent[]): void {
    for (const e of ev) this.h.onEvent(e);
    if (ev.length) this.h.onChange();
  }

  private clearTimers(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.webTimer) clearTimeout(this.webTimer);
    this.webTimer = null;
  }
}
