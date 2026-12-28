/**
 * Product identity — the ONLY place the product name lives.
 * Gomnote, at gomnote.app. Reference these
 * constants instead of writing the name or the domain anywhere else in code.
 */
import os from "node:os";
import path from "node:path";

export const APP = {
  /** Display name (UI, README, markdown footer). */
  name: "Gomnote",
  /** Lowercase id: package name, folders, bundle suffix. No diacritics. */
  id: "gomnote",
  /** Prefix for environment variables, e.g. GOMNOTE_MODELS_DIR. */
  envPrefix: "GOMNOTE",
  tagline: "gom cuộc họp thành ghi chú, hiểu cả khi bạn nói tiếng Việt xen tiếng Anh",
  /** Website and project mail domain. */
  domain: "gomnote.app",
} as const;

/**
 * The project's own server, for the optional account (docs/design/pro.md). Signed out, the app only asks it for
 * the newest version (UPDATE_URL).
 * <PREFIX>_CLOUD_URL overrides it (development); set but empty = a build without a server: no account in Settings.
 */
export const CLOUD_URL = `https://notes.${APP.domain}`;

/** The newest release (domain/update/). Asked with or without an account, and also when <PREFIX>_CLOUD_URL is set. */
export const UPDATE_URL = `${CLOUD_URL}/v1/latest.json`;

/** Where "Upgrade" goes: the website sells, the app handles no payment. `?feature=<id>` says what was locked. */
export const UPGRADE_URL = `https://${APP.domain}/pro`;

/** What leaves the computer, and every company that may get it. The app itself does not name the ones behind the project's own models. */
export const PRIVACY_URL = `https://${APP.domain}/privacy`;

export function env(name: string): string | undefined {
  return process.env[`${APP.envPrefix}_${name}`];
}

/**
 * The app home: models, notes, recordings, data.
 * - macOS: ~/Library/Application Support/<id>
 * - Windows: %LOCALAPPDATA%\<id>, not %APPDATA% (Roaming): models are gigabytes, and a roaming profile
 *   (common on office domains) would copy them at every sign-in.
 */
export function appSupportDir(): string {
  const own = env("HOME_DIR");
  if (own) return own;
  if (process.platform === "win32") {
    return path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local"), APP.id);
  }
  return path.join(os.homedir(), "Library", "Application Support", APP.id);
}

/**
 * Windows: the id the taskbar, notifications and the app's registry entry go by; run from source (scripts/make-bundle-windows.mjs)
 * and installed (scripts/installer.nsi, which also puts it on the shortcuts). Same as the bundle ids on macOS. Never change the
 * installed one after the first release: shortcuts pinned to the taskbar carry it.
 */
export const APP_USER_MODEL_ID = `local.${APP.id}`;
export const INSTALLED_APP_ID = APP.domain.split(".").reverse().join(".");

/** File name of an executable we build (whisper-server, llama-server, mic-watch): `.exe` on Windows. */
export function exe(name: string): string {
  return process.platform === "win32" ? `${name}.exe` : name;
}
