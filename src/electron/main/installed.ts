/** Run from an installer's copy, or from source? `app.isPackaged` cannot tell: it only looks at the name of the executable. */
import path from "node:path";
import { app } from "electron";
import { APP_USER_MODEL_ID, INSTALLED_APP_ID } from "../../core/app.js";

/** The installers put the app in Electron's own resources folder (scripts/stage-app.mjs). */
export function isInstalled(): boolean {
  return path.relative(path.join(process.resourcesPath, "app"), app.getAppPath()) === "";
}

/** Windows: who the taskbar and the notifications think this is. */
export function appUserModelId(): string {
  return isInstalled() ? INSTALLED_APP_ID : APP_USER_MODEL_ID;
}
