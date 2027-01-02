/**
 * The app's windows:
 *   app window      UI (sidebar of meetings + detail); closing hides it, recording and processing keep running
 *   capture window  hidden; getUserMedia mic + getDisplayMedia loopback → RecorderMessage over IPC
 *   prompt window   meeting-detection popup (detect.ts decides what it asks)
 */
import path from "node:path";
import { app, BrowserWindow, nativeTheme as theme, screen, systemPreferences } from "electron";
import { APP } from "../../core/app.js";
import { promptView, type Prompt } from "../../domain/meeting-detect/prompt.js";
import type { IpcEvent, IpcEvents } from "../ipc/contract.js";
import type { PromptUi } from "../../app/meeting-detect.js";
import { BOUNDS_V, cornerBounds, windowBounds, type PrefsFile } from "../../app/prefs.js";
import { appUserModelId, isInstalled } from "./installed.js";

/** Push an event of the IPC contract (ipc/contract.ts IpcEvents) to the app window. */
export type Send = <E extends IpcEvent>(channel: E, ...payload: IpcEvents[E] extends undefined ? [] : [IpcEvents[E]]) => void;

export type Nav = IpcEvents["nav"];

export interface WindowOptions {
  /** dist/electron: preload.cjs and renderer/ are there. */
  dir: string;
  prefs: PrefsFile;
  /** Dev runs: never shown, saved bounds ignored. */
  isolated: boolean;
  /** Quitting: closing the app window really closes it. */
  quitting: () => boolean;
  log: (m: string) => void;
}

const webPrefs = (dir: string) =>
  ({
    preload: path.join(dir, "preload.cjs"),
    contextIsolation: true,
    sandbox: true,
    nodeIntegration: false,
  }) as const;

function nativeTheme(): "dark" | "light" {
  if (process.platform !== "darwin") return theme.shouldUseDarkColors ? "dark" : "light";
  return systemPreferences.getEffectiveAppearance?.() === "dark" ? "dark" : "light";
}

/** macOS: content under the title bar, traffic lights inset. Elsewhere the system title bar (with its window buttons). */
const titleBar = process.platform === "darwin" ? ({ titleBarStyle: "hiddenInset", trafficLightPosition: { x: 16, y: 16 } } as const) : {};

const WIN = process.platform === "win32";
/** Windows: icon of the title bar and the taskbar (scripts/make-ico.mjs). macOS takes the bundle's. */
const windowsIcon = (dir: string) => path.join(dir, "..", "..", "assets", "icon.ico");

const MIN_SIZE = { minWidth: 760, minHeight: 500 };

export class AppWindow {
  private win: BrowserWindow | null = null;
  /** In the corner: what to go back to. */
  private before: { bounds: Electron.Rectangle; maximized: boolean } | null = null;

  constructor(private readonly o: WindowOptions) {}

  /** The window if it exists (may be hidden). */
  get(): BrowserWindow | null {
    return this.win && !this.win.isDestroyed() ? this.win : null;
  }

  readonly send: Send = (channel, ...payload) => {
    this.get()?.webContents.send(channel, ...payload);
  };

  /** Open (create if needed), bring to front, then navigate. */
  show(nav?: Nav): void {
    const w = this.get() ?? this.create();
    if (w.isMinimized()) w.restore();
    w.show();
    w.focus();
    // Without a Dock icon macOS leaves the app behind the one in front.
    if (app.dock && !app.dock.isVisible()) app.focus({ steal: true });
    if (nav) this.send("nav", nav);
  }

  /**
   * Small, in the corner and above the browser, while the user signs in there; then back as it was. A full-screen window stays:
   * macOS does not resize one, and the browser opens in another space anyway.
   */
  corner(on: boolean): void {
    const w = this.get();
    if (!w || on === !!this.before) return;
    if (on) {
      if (w.isFullScreen() || !w.isVisible() || w.isMinimized()) return;
      this.before = { bounds: w.getNormalBounds(), maximized: WIN && w.isMaximized() };
      if (this.before.maximized) w.unmaximize();
      const b = cornerBounds(screen.getDisplayMatching(w.getBounds()).workArea);
      w.setMinimumSize(b.width, b.height);
      w.setBounds(b);
    } else {
      const { bounds, maximized } = this.before!;
      w.setMinimumSize(MIN_SIZE.minWidth, MIN_SIZE.minHeight);
      w.setBounds(bounds);
      if (maximized) w.maximize();
      this.before = null;
    }
    w.setAlwaysOnTop(on, "floating");
  }

  /** `show: false` = made, but not shown yet. */
  create({ show = true } = {}): BrowserWindow {
    const { prefs, isolated } = this.o;
    const w = new BrowserWindow({
      ...windowBounds(
        prefs.read(),
        { workAreaOf: (b) => screen.getDisplayMatching(b).workArea, primary: screen.getPrimaryDisplay().workArea },
        !isolated,
      ),
      ...MIN_SIZE,
      show: false,
      title: APP.name,
      ...(WIN ? { icon: windowsIcon(this.o.dir) } : {}),
      ...titleBar,
      backgroundColor: nativeTheme() === "dark" ? "#1a1a1c" : "#ffffff",
      webPreferences: webPrefs(this.o.dir),
    });
    this.win = w;
    this.before = null;
    // Pinned to the taskbar: opens this app again, not Electron without one (run from source, the app is an argument).
    if (WIN)
      w.setAppDetails({
        appId: appUserModelId(),
        appIconPath: windowsIcon(this.o.dir),
        relaunchCommand: isInstalled() ? `"${process.execPath}"` : `"${process.execPath}" "${app.getAppPath()}"`,
        relaunchDisplayName: APP.name,
      });
    // Remember size/position (normal bounds: leaving fullscreen restores them).
    let saveTimer: NodeJS.Timeout | undefined;
    const saveBounds = () => {
      clearTimeout(saveTimer);
      if (!w.isDestroyed() && !w.isFullScreen() && !this.before) prefs.write({ bounds: w.getNormalBounds(), boundsV: BOUNDS_V });
    };
    const saveSoon = () => {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(saveBounds, 500);
    };
    w.on("resize", saveSoon);
    w.on("move", saveSoon);
    // Closing the window hides it; recording and processing keep running.
    w.on("close", (e) => {
      saveBounds();
      if (!this.o.quitting()) {
        e.preventDefault();
        w.hide();
      }
    });
    w.webContents.on("console-message", (e) => {
      if (e.level === "error" || e.level === "warning") this.o.log(`ui: ${e.message}`);
    });
    w.once("ready-to-show", () => {
      if (show && !isolated) w.show();
    });
    void w.loadFile(path.join(this.o.dir, "renderer", "app.html"));
    return w;
  }
}

/**
 * The hidden capture window. `gone` runs when its renderer dies (the caller reloads it and re-attaches
 * capture if a recording runs).
 */
export function createCaptureWindow(o: WindowOptions, gone: (w: BrowserWindow) => void): BrowserWindow {
  const w = new BrowserWindow({
    width: 200,
    height: 100,
    show: false,
    skipTaskbar: true,
    webPreferences: { ...webPrefs(o.dir), backgroundThrottling: false },
  });
  w.webContents.on("console-message", (e) => {
    if (e.level !== "debug") o.log(`capture: ${e.message}`);
  });
  w.webContents.on("render-process-gone", (_e, d) => {
    o.log(`capture renderer gone (${d.reason})`);
    gone(w);
  });
  void w.loadFile(path.join(o.dir, "renderer", "capture.html"));
  return w;
}

/** Before the popup has measured itself: wide enough that the bar it draws is never clipped (the window is transparent). */
const PROMPT_START_SIZE = { width: 820, height: 120 };
/** Gap to the top edge of the work area (under the menu bar), as the popup sits at the top centre. */
const PROMPT_TOP = 10;

/**
 * Popup (meeting detection step 2): one bar at the **top centre** of the screen the pointer is on, over
 * full-screen calls too — where a call app has nothing of its own and the eye is already looking (as Notion does).
 * Shown without taking focus from the call app. Silent (quy tắc #2).
 * Not a Notification: macOS shows no action buttons for an unsigned app's notifications.
 *
 * The window is transparent, so anything around the bar would still swallow clicks meant for the call app:
 * the renderer measures the bar after every render (`promptSize`) and `fit` shrinks the window onto it.
 */
export class PromptWindow implements PromptUi {
  private win: BrowserWindow | null = null;
  private current: Prompt | null = null;
  /** Size of the bar last measured by the renderer; until then the window starts over-wide. */
  private size = { ...PROMPT_START_SIZE };

  constructor(private readonly dir: string) {}

  get(): BrowserWindow | null {
    return this.win && !this.win.isDestroyed() ? this.win : null;
  }

  show(p: Prompt): void {
    this.current = p;
    let w = this.get();
    if (!w) {
      w = new BrowserWindow({
        ...this.size,
        show: false,
        type: "panel",
        frame: false,
        transparent: true,
        hasShadow: true,
        resizable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        skipTaskbar: true,
        alwaysOnTop: true,
        webPreferences: webPrefs(this.dir),
      });
      // One above "screen-saver", the highest named level: Notion's meeting popup sits at that level, in the same spot.
      w.setAlwaysOnTop(true, "screen-saver", 1);
      // Without skipTransformProcessType Electron turns the whole app into a UIElement one to float over full-screen apps:
      // no Dock icon and no place in Stage Manager until the app is restarted. `type: "panel"` floats there without it.
      w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
      const created = w;
      created.on("closed", () => {
        if (this.win === created) this.win = null;
      });
      created.webContents.once("did-finish-load", () => {
        if (this.current && this.win === created) {
          created.webContents.send("prompt", promptView(this.current, APP.name));
          created.showInactive();
        }
      });
      this.win = created;
      void created.loadFile(path.join(this.dir, "renderer", "prompt.html"));
    } else {
      w.webContents.send("prompt", promptView(p, APP.name));
      w.showInactive();
    }
    this.place(w);
  }

  /** The popup measured the bar it drew: make the window exactly that, still centred. */
  fit(width: number, height: number): void {
    this.size = { width, height };
    const w = this.get();
    if (w) this.place(w);
  }

  private place(w: BrowserWindow): void {
    const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    const width = Math.min(this.size.width, area.width - 32);
    w.setBounds({ x: area.x + Math.round((area.width - width) / 2), y: area.y + PROMPT_TOP, width, height: this.size.height });
    // macOS shapes the window shadow from what the window draws and keeps that shape until it is told otherwise:
    // after a resize the old shadow would stay, as a dark rim around the new capsule. Turning it off and on recomputes it.
    w.setHasShadow(false);
    w.setHasShadow(true);
  }

  hide(): void {
    this.current = null;
    this.get()?.hide();
  }
}
