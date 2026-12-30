/** Where the app shows besides its window: the Dock (macOS), and the system's list of what opens at login. */
import { app } from "electron";
import { isInstalled } from "./installed.js";

/** Windows: how the app knows it was opened at login. macOS says so itself. */
const LOGIN_ARG = "--opened-at-login";
const loginArgs = process.platform === "win32" ? { args: [LOGIN_ARG] } : {};

/** null from source: the system would open Electron without knowing which app to run. */
export function loginItem(): { read: () => "on" | "off" | "blocked"; write: (on: boolean) => void } | null {
  if (!isInstalled()) return null;
  return {
    read: () => {
      const s = app.getLoginItemSettings(loginArgs);
      // Registered, but the user switched it off in System Settings → General → Login Items: only they can turn it on.
      if (process.platform === "darwin" && s.status === "requires-approval") return "blocked";
      return s.openAtLogin ? "on" : "off";
    },
    write: (on) => app.setLoginItemSettings({ openAtLogin: on, ...loginArgs }),
  };
}

export function openedAtLogin(): boolean {
  if (process.platform === "win32") return process.argv.includes(LOGIN_ARG);
  return process.platform === "darwin" && app.getLoginItemSettings().wasOpenedAtLogin;
}

/** Electron ignores a `dock.hide()` within a second of the last change (macOS would leave a second icon). */
const DOCK_SETTLE_MS = 1200;
let dockTimer: NodeJS.Timeout | undefined;

/** `after`: macOS puts the app behind the others when its icon comes or goes. */
export function showInDock(on: boolean, after: () => void = () => {}): void {
  clearTimeout(dockTimer);
  const dock = app.dock;
  if (!dock || dock.isVisible() === on) return;
  if (on) void dock.show().then(after);
  else {
    dock.hide();
    after();
  }
  dockTimer = setTimeout(() => showInDock(on, after), DOCK_SETTLE_MS);
}
