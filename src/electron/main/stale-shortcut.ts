/**
 * Windows takes a taskbar icon from the Start menu shortcut that carries the window's app id. Electron makes that shortcut
 * itself at the first notification, named after the executable: run by plain electron.exe (before we had our own executable, or
 * when it cannot be built, scripts/run-app.mjs) it is "Electron.lnk" with our id, and our taskbar button shows Electron's logo
 * from then on. Our own executable makes another one and leaves that file alone.
 */
import fs from "node:fs";
import path from "node:path";

export interface StaleShortcutOptions {
  /** %APPDATA% */
  appData: string;
  appId: string;
  /** shell.readShortcutLink; throws when the file cannot be read. */
  read: (file: string) => { appUserModelId?: string };
}

/** Remove "Electron.lnk" if it carries our id (another project's stays). Returns the file removed, or null. */
export function removeStaleShortcut({ appData, appId, read }: StaleShortcutOptions): string | null {
  const file = path.join(appData, "Microsoft", "Windows", "Start Menu", "Programs", "Electron.lnk");
  try {
    if (!fs.existsSync(file) || read(file).appUserModelId !== appId) return null;
    fs.rmSync(file);
    return file;
  } catch {
    return null; // only the icon is at stake
  }
}
